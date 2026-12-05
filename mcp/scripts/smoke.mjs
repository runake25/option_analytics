import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { spawn } from 'node:child_process';
import { request } from 'node:http';

const env = { ...getDefaultEnvironment(), OD_API_URL: process.env.OD_API_URL ?? 'http://backend:8080' };
const PORT = 8090;
const SERVER = ['--max-old-space-size=64', 'dist/server.mjs'];
const COLD_LIMIT_MS = 1_500;

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const JSON_HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
const LIST_TOOLS = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });

/** A POST through node:http rather than fetch, which cannot set Host. */
function post(body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: PORT, path: '/mcp', method: 'POST', headers: { ...JSON_HEADERS, ...headers } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (text += d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

function holdOpen() {
  const req = request({ host: '127.0.0.1', port: PORT, path: '/mcp', method: 'POST', headers: { ...JSON_HEADERS, 'content-length': '100' } });
  req.on('error', () => {});
  req.flushHeaders();
  return req;
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function connect(transport) {
  const client = new Client({ name: 'options-desk-smoke', version: '0.0.0' });
  await client.connect(transport);
  // The client validates structuredContent only for tools it has listed.
  const { tools } = await client.listTools();
  return { client, tools };
}

const stdio = () => connect(new StdioClientTransport({ command: process.execPath, args: SERVER, env, stderr: 'inherit' }));

async function call(client, name, args, expectError = false) {
  const t0 = performance.now();
  const res = await client.callTool({ name, arguments: args });
  const ms = Math.round(performance.now() - t0);
  const text = res.content[0]?.type === 'text' ? res.content[0].text : '';
  assert(Boolean(res.isError) === expectError, `${name} ${JSON.stringify(args)}: ${text}`);
  const body = res.structuredContent ?? JSON.parse(text);
  console.log(`\n${name} ${JSON.stringify(args)}\n  ${ms} ms, ${text.length} chars (~${Math.round(text.length / 4)} tokens)`);
  if (expectError) {
    console.log(`  error: ${JSON.stringify(body.error)}`);
    return body;
  }
  console.log(`  summary: ${body.summary}`);
  if (body.warnings.length) console.log(`  warnings: ${body.warnings.join(', ')}`);
  if (body.links) console.log(`  builder: ${body.links.builder}`);
  return body;
}

async function strikesNearMonth(client, snapshot, underlying) {
  const e = snapshot.data.expiries.reduce((a, b) => (Math.abs(b.days - 30) < Math.abs(a.days - 30) ? b : a));
  const chain = await call(client, 'get_chain', { underlying, expiry: e.expiry_code });
  const at = chain.data.columns.indexOf('strike');
  const strikes = chain.data.rows.map((r) => r[at]);
  const above = strikes.filter((s) => s > chain.data.forward_usd).sort((a, b) => a - b);
  const below = strikes.filter((s) => s < chain.data.forward_usd).sort((a, b) => b - a);
  assert(above.length >= 4 && below.length >= 4, `${underlying} ${e.expiry_code}: too few strikes near the forward`);
  return { expiry: e.expiry_code, above, below };
}

const { client, tools } = await stdio();
console.log(`stdio: ${tools.length} tools: ${tools.map((t) => t.name).join(', ')}`);
assert(tools.every((t) => t.outputSchema && t.annotations?.readOnlyHint === true), 'every tool publishes an outputSchema and is read-only');
assert(tools.every((t) => t.inputSchema.additionalProperties === false), 'every input schema refuses unknown keys');

const btcSnap = await call(client, 'get_market_snapshot', { underlying: 'BTC' });
const ethSnap = await call(client, 'get_market_snapshot', { underlying: 'ETH' });
const btc = await strikesNearMonth(client, btcSnap, 'BTC');
const eth = await strikesNearMonth(client, ethSnap, 'ETH');
await call(client, 'get_vol_surface', { underlying: 'BTC' });
await call(client, 'get_vol_surface', { underlying: 'ETH' });

const bearCall = {
  underlying: 'BTC',
  name: `Bear call ${btc.above[0]}/${btc.above[2]}`,
  legs: [
    { side: 'short', type: 'call', strike: btc.above[0], expiry: btc.expiry, size: 0.1 },
    { side: 'long', type: 'call', strike: btc.above[2], expiry: btc.expiry, size: 0.1 },
  ],
};
await call(client, 'price_strategy', bearCall);
await call(client, 'price_strategy', {
  underlying: 'BTC',
  legs: [
    { side: 'long', type: 'put', strike: btc.below[3], expiry: btc.expiry, size: 0.1 },
    { side: 'short', type: 'put', strike: btc.below[1], expiry: btc.expiry, size: 0.1 },
    { side: 'short', type: 'call', strike: btc.above[1], expiry: btc.expiry, size: 0.1 },
    { side: 'long', type: 'call', strike: btc.above[3], expiry: btc.expiry, size: 0.1 },
  ],
});
const strangle = await call(client, 'price_strategy', {
  underlying: 'BTC',
  name: '16-delta strangle',
  legs: [
    { side: 'short', type: 'put', delta: -0.16, expiry: btc.expiry, size: 0.1 },
    { side: 'short', type: 'call', delta: 0.16, expiry: btc.expiry, size: 0.1 },
  ],
});
assert(
  strangle.data.legs.map((l) => l.target_delta).join() === '-0.16,0.16' && strangle.summary.includes('Strikes by delta: 16Δ put → '),
  'a delta-leg strangle picks listed strikes and names them',
);
await call(client, 'price_strategy', {
  underlying: 'ETH',
  name: 'Covered call',
  legs: [
    { side: 'long', type: 'underlying', size: 1 },
    { side: 'short', type: 'call', strike: eth.above[1], expiry: eth.expiry, size: 1 },
  ],
});
await call(client, 'get_implied_distribution', { underlying: 'BTC', expiry: btc.expiry, levels: [btc.below[3], btc.above[3]] });

const unlisted = btc.above[0] + 1;
const bad = await call(client, 'price_strategy', { underlying: 'BTC', legs: [{ side: 'long', type: 'call', strike: unlisted, expiry: btc.expiry, size: 0.1 }] }, true);
assert(bad.error.code === 'unknown_strike' && bad.error.valid.includes(btc.above[0]), 'an unlisted strike fails with unknown_strike and the nearest listed strikes');

const misspelt = await client.callTool({ name: 'get_chain', arguments: { underlying: 'BTC', expiration: btc.expiry } });
const misspeltText = misspelt.content[0]?.text ?? '';
console.log(`\nget_chain with an unknown key: isError ${misspelt.isError}: ${misspeltText}`);
assert(misspelt.isError === true && misspeltText.includes('"expiration"'), 'an unknown key is an isError result that names it');
await client.close();

const http = spawn(process.execPath, [...SERVER, '--http'], { env: { ...env, PORT: String(PORT) }, stdio: ['ignore', 'inherit', 'pipe'] });
try {
  await new Promise((resolve, reject) => {
    http.stderr.on('data', (d) => {
      process.stderr.write(d);
      if (String(d).includes('listening')) resolve();
    });
    http.once('exit', (code) => reject(new Error(`--http exited with ${code}`)));
  });
  const base = `http://127.0.0.1:${PORT}`;
  const status = async (label, want, init, path = '/mcp') => {
    const res = await fetch(`${base}${path}`, init);
    console.log(`${label}: ${res.status} ${await res.text()}`);
    assert(res.status === want, `${label}: wanted ${want}`);
  };
  console.log('\nhttp:');
  await status('GET /health', 200, undefined, '/health');
  await status('GET /mcp', 405);
  await status('POST /mcp with bad JSON', 400, { method: 'POST', body: '{', headers: { 'content-type': 'application/json' } });
  await status('POST /mcp over 64 KB', 413, { method: 'POST', body: 'x'.repeat(70_000), headers: { 'content-type': 'application/json' } });
  await status('GET /other', 404, undefined, '/other');
  const batch = JSON.stringify([JSON.parse(LIST_TOOLS), { ...JSON.parse(LIST_TOOLS), id: 2 }]);
  await status('POST /mcp with a JSON-RPC batch', 400, { method: 'POST', body: batch, headers: JSON_HEADERS });

  const rebound = await post(LIST_TOOLS, { host: 'evil.example:8090' });
  console.log(`POST /mcp with Host evil.example:8090: ${rebound.status} ${rebound.text}`);
  assert(rebound.status === 403, 'a loopback bind refuses a foreign Host header');

  const held = Array.from({ length: 8 }, holdOpen);
  await pause(300);
  const busy = await post(LIST_TOOLS);
  console.log(`POST /mcp with 8 requests in flight: ${busy.status} retry-after ${busy.headers['retry-after']} ${busy.text}`);
  assert(busy.status === 503 && busy.headers['retry-after'] === '1', 'a ninth request in flight is a 503 with retry-after 1');
  for (const req of held) req.destroy();
  let freed = null;
  for (let i = 0; i < 20 && freed?.status !== 200; i++) {
    await pause(50);
    freed = await post(LIST_TOOLS);
  }
  console.log(`POST /mcp after the 8 close: ${freed?.status}`);
  assert(freed?.status === 200, 'closed requests give their slots back');
  const statuses = [];
  for (let i = 0; i < 12; i++) statuses.push((await post(LIST_TOOLS)).status);
  console.log(`12 POST /mcp one after another: ${statuses.join(' ')}`);
  assert(statuses.every((s) => s === 200), 'completed requests give their slots back');
  const remote = await connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  console.log(`initialize over HTTP: ${remote.tools.length} tools`);
  await call(remote.client, 'price_strategy', bearCall);
  await remote.client.close();
} finally {
  http.kill();
}

console.log('\ncold get_vol_surface, a fresh server process each (backend read plus every SVI fit for the underlying):');
for (const underlying of ['BTC', 'ETH']) {
  const fresh = await stdio();
  const t0 = performance.now();
  const res = await fresh.client.callTool({ name: 'get_vol_surface', arguments: { underlying } });
  const ms = Math.round(performance.now() - t0);
  assert(!res.isError, `${underlying} get_vol_surface failed`);
  console.log(`  ${underlying}: ${ms} ms${ms > COLD_LIMIT_MS ? ` OVER ${COLD_LIMIT_MS} ms` : ''}`);
  await fresh.client.close();
}
console.log('\nsmoke: ok');
