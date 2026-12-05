// Audit reproductions for the HTTP and stdio transports: each case starts dist/server.mjs, so run `npm run build` first.
//   cd mcp && npm run build && node scripts/audit-transport.mjs
// Every case prints PASS or FAIL with the finding ID and exits 1 if any fail. No case reaches the market backend:
// OD_API_URL points at a closed port, and none of the requests is a tool call.
import { spawn } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';

const SERVER = ['dist/server.mjs'];
const BASE_ENV = { PATH: process.env.PATH, OD_API_URL: 'http://127.0.0.1:9' };
const LIST_TOOLS = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });

let failures = 0;
function report(cond, msg) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);
  if (!cond) failures++;
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

/** Starts the HTTP server with extra env and resolves once it logs that it is listening. */
async function startHttp(env) {
  const port = await freePort();
  const child = spawn(process.execPath, [...SERVER, '--http'], { env: { ...BASE_ENV, PORT: String(port), ...env }, stdio: ['ignore', 'ignore', 'pipe'] });
  let log = '';
  await new Promise((resolve, reject) => {
    child.stderr.on('data', (d) => {
      log += d;
      if (log.includes('listening on')) resolve();
    });
    child.on('exit', (code) => reject(new Error(`server exited ${code}: ${log}`)));
    setTimeout(() => reject(new Error(`server did not start: ${log}`)), 5_000);
  });
  return { port, child, log: () => log, stop: () => child.kill() };
}

/** Sends raw bytes and returns the status line and body seen within `waitMs`. */
function raw(port, bytes, { waitMs = 700, host = '127.0.0.1' } = {}) {
  return new Promise((resolve) => {
    let data = '';
    const socket = net.connect(port, host, () => socket.write(bytes));
    socket.on('data', (d) => (data += d));
    socket.on('error', (e) => resolve({ error: e.code ?? String(e), status: 0, body: '' }));
    setTimeout(() => {
      socket.destroy();
      resolve({ status: Number(/^HTTP\/1\.1 (\d{3})/.exec(data)?.[1] ?? 0), body: data.split('\r\n\r\n')[1] ?? '' });
    }, waitMs);
  });
}

const post = (host, body) =>
  `POST /mcp HTTP/1.1\r\nHost: ${host}\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`;

// mcp-07: a request target that URL cannot parse against a base ("///", "/\") makes handleHttp throw before it routes,
// so the client gets a 500 "Internal error" and the server logs a stack for what is a plain 404.
{
  const s = await startHttp({ HOST: '127.0.0.1' });
  const a = await raw(s.port, `GET /// HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nConnection: close\r\n\r\n`);
  const b = await raw(s.port, `GET /\\ HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nConnection: close\r\n\r\n`);
  report(a.status >= 400 && a.status < 500 && b.status >= 400 && b.status < 500, `mcp-07-unparseable-request-target-is-500: GET /// -> ${a.status}, GET /\\ -> ${b.status}; server log: ${/Invalid URL/.test(s.log()) ? 'logged "Invalid URL" stack' : 'quiet'}`);

  // mcp-14: host names are case-insensitive (RFC 3986 section 3.2.2, RFC 9110 section 7.2); the Host check compares bytes.
  const lower = await raw(s.port, post(`localhost:${s.port}`, LIST_TOOLS));
  const upper = await raw(s.port, post(`LOCALHOST:${s.port}`, LIST_TOOLS));
  report(lower.status === 200 && upper.status === 200, `mcp-14-host-check-is-case-sensitive: Host localhost -> ${lower.status}, Host LOCALHOST -> ${upper.status}`);

  // mcp-09: "64 KB body cap". Without a Content-Length the server cannot refuse up front, but it should answer 413 as soon
  // as the body passes 64 KB; it reads (and discards) the rest of the stream first, so the answer comes only when the sender stops.
  const big = 'a'.repeat(70_000);
  const chunked = `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n${big.length.toString(16)}\r\n${big}\r\n`;
  const over = await raw(s.port, chunked, { waitMs: 1_500 });
  report(over.status === 413, `mcp-09-body-cap-drains-whole-stream: 70 KB sent, stream left open for 1.5 s -> status ${over.status || 'none yet'}`);
  s.stop();
}

// mcp-08: HOST set but empty (an unset compose variable, `HOST=`) is not the default 127.0.0.1: `env.HOST ?? default`
// keeps '', listen() then binds every interface, and the Host check (loopback binds only) is off.
{
  const s = await startHttp({ HOST: '' });
  const external = Object.values(os.networkInterfaces())
    .flat()
    .find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
  const probe = external ?? '::1';
  const reached = await raw(s.port, post(`${probe}:${s.port}`, LIST_TOOLS), { host: probe });
  const evil = await raw(s.port, post(`evil.example:${s.port}`, LIST_TOOLS), { host: '127.0.0.1' });
  report(reached.status === 0 && evil.status === 403, `mcp-08-empty-host-binds-all-interfaces: HOST="" reached on ${probe} -> ${reached.status || reached.error}; Host evil.example -> ${evil.status}; log: ${s.log().trim().split('\n')[0]}`);
  s.stop();
}

// mcp-10: PORT only matters with --http, but parseConfig validates it in every mode, so a stdio server exits with code 2
// when the shell exports PORT empty or non-numeric (a client config that inherits it, or an unset template variable).
{
  const child = spawn(process.execPath, SERVER, { env: { ...BASE_ENV, PORT: 'not-a-port' }, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  let exited = null;
  child.on('exit', (code) => (exited = code));
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'audit', version: '0' } } })}\n`);
  await pause(1_500);
  report(exited === null && out.includes('"serverInfo"'), `mcp-10-stdio-rejects-unused-port: PORT=not-a-port, stdio -> ${exited === null ? 'running' : `exit ${exited}`}${err ? `; stderr: ${err.split('\n')[0]}` : ''}`);
  child.kill();
}

console.log(failures ? `audit-transport: ${failures} failed` : 'audit-transport: all passed');
process.exit(failures ? 1 : 0);
