// get_history against a fake backend: the request it makes, the series and chart it returns, and every way history can be missing.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { pngInfo, svgToPng } from './chart/raster';
import { inputSchema } from './contract';
import { createServer } from './server';
import { FIXTURE_NOW, FIXTURE_SITE, fixtureSnapshot } from './testdata';
import { getHistory } from './tools/get_history';

let failures = 0;
let passes = 0;
function ok(cond: unknown, msg: string): void {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);
  if (cond) passes++;
  else failures++;
}

const INSTRUMENT = 'BTC-25DEC26-60000-C';
const api = new URL('http://backend.invalid:8080');
const seen: URL[] = [];

function backend(status: number, body: unknown): typeof fetch {
  return ((input: URL | string) => {
    seen.push(new URL(String(input)));
    return Promise.resolve(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
  }) as typeof fetch;
}

function history(n: number, t0 = Date.parse('2026-12-04T00:00:00Z'), step = 15 * 60_000) {
  const data = Array.from({ length: n }, (_, i) => ({
    time: new Date(t0 + i * step).toISOString(),
    mark_price: 2000 + 300 * Math.sin(i / 7) + i,
    underlying_price: 51000 + 40 * i,
    mark_iv: 52 + 3 * Math.cos(i / 9),
  }));
  return { instrument_name: INSTRUMENT, start_time: data[0]?.time, end_time: data[n - 1]?.time, count: n, data };
}

async function load(f: typeof fetch, input: Record<string, unknown> = { instrument: INSTRUMENT }) {
  return getHistory.load?.({ api, fetch: f }, inputSchema(getHistory).parse(input) as never);
}
const isFailureLike = (v: unknown): v is { ok: false; error: { code: string; message: string } } => typeof v === 'object' && v !== null && 'ok' in v && v.ok === false;
const snap = fixtureSnapshot();
async function runWith(f: typeof fetch, input: Record<string, unknown> = { instrument: INSTRUMENT }) {
  const parsed = inputSchema(getHistory).parse(input);
  const loaded = await getHistory.load?.({ api, fetch: f }, parsed as never);
  if (isFailureLike(loaded)) return loaded;
  return getHistory.run({ snapshot: snap, now: FIXTURE_NOW, site: FIXTURE_SITE, loaded }, parsed as never);
}
const err = (o: unknown): { code: string; message: string } | null => (isFailureLike(o) ? o.error : null);

// The request.
const out = await runWith(backend(200, history(96)), { instrument: INSTRUMENT, window: '4h' });
const url = seen[0];
const span = Date.parse(url.searchParams.get('end_time') ?? '') - Date.parse(url.searchParams.get('start_time') ?? '');
ok(url.origin === api.origin && url.pathname === `/api/history/${INSTRUMENT}` && url.searchParams.get('timeframe') === '4h' && Math.abs(span - 4 * 3_600_000) < 1000, `asks GET /api/history/{instrument}?timeframe=4h over a 4 hour span: ${url.pathname}${url.search.slice(0, 60)}`);

// The result.
ok(out.ok === true, 'a 200 gives a result');
if (out.ok) {
  const d = out.data;
  ok(d.samples === 96 && d.shown === 48 && d.series.time.length === 48 && d.series.mark_price_usd.length === 48, `96 samples are cut to 48 rows in the summary: ${d.samples} -> ${d.shown}`);
  ok(d.series.time[0] === history(96).data[0].time && d.series.time[47] === history(96).data[95].time, 'the first and last bucket are kept');
  const chart = out.charts?.[0];
  const price = chart?.model.panels[0].series[0];
  const ivs = chart?.model.panels[1].series[0];
  ok(chart?.kind === 'history' && chart.model.panels.length === 2, 'two panels: mark price and mark IV');
  ok(!!price && Math.abs(Math.max(...price.ys) - d.mark_price_usd.high) < 0.005 && Math.abs(Math.min(...price.ys) - d.mark_price_usd.low) < 0.005 && price.ys.length === 96, `chart high ${price && Math.max(...price.ys).toFixed(2)} and low match the data and it plots all 96 buckets`);
  ok(!!ivs && Math.abs(Math.max(...ivs.ys) / 100 - d.mark_iv.high) < 1e-4, 'chart IV high matches the data');
  ok(out.summary.includes('last 4h') && out.summary.includes('mark IV'), `summary: ${out.summary.slice(0, 90)}...`);
  const png = chart ? pngInfo(await svgToPng(chart.svg)) : null;
  ok(png?.width === 960, 'the chart rasterizes to a PNG');
}
const full = await runWith(backend(200, history(96)), { instrument: INSTRUMENT, detail: 'full' });
ok(full.ok && full.data.shown === 96, 'detail full returns every bucket');
const sparse = await runWith(backend(200, { ...history(3), data: [...history(3).data, { time: '2026-12-04T01:00:00Z', mark_price: 0, underlying_price: 0, mark_iv: 0 }] }));
ok(sparse.ok && sparse.data.samples === 3, 'buckets with no price or IV are left out');

// Missing history.
for (const [status, code, text] of [
  [404, 'history_unavailable', '404'],
  [503, 'history_unavailable', '503'],
  [500, 'history_unavailable', '500'],
  [400, 'unknown_instrument', '400'],
] as const) {
  const e = err(await load(backend(status, { error: 'x' })));
  ok(e?.code === code && e.message.includes(text), `HTTP ${status} is ${code}: ${e?.message.slice(0, 80)}`);
}
const down = err(await load((() => Promise.reject(new Error('ECONNREFUSED'))) as typeof fetch));
ok(down?.code === 'history_unavailable', 'a refused connection is history_unavailable');
ok(err(await load(backend(200, 'not json')))?.code === 'history_unavailable', 'a body that is not JSON is history_unavailable');
ok(err(await load(backend(200, { hello: 1 })))?.code === 'history_unavailable', 'a body of the wrong shape is history_unavailable');
ok(err(await runWith(backend(200, history(1))))?.code === 'no_quotes', 'under two usable samples is no_quotes');
ok(err(await runWith(backend(200, { ...history(0), data: [] })))?.code === 'no_quotes', 'an empty window is no_quotes');
ok(!inputSchema(getHistory).safeParse({ instrument: 'BTC-PERPETUAL' }).success && !inputSchema(getHistory).safeParse({ instrument: '../../etc' }).success, 'only option names are accepted as instrument');

// Over MCP.
for (const [status, label] of [[200, 'a result with a PNG'], [404, 'a clear tool error']] as const) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer({ market: { snapshot: () => Promise.resolve(snap) }, api, fetch: backend(status, status === 200 ? history(48) : { error: 'nope' }), site: FIXTURE_SITE, version: 'check' }).connect(serverSide);
  const client = new Client({ name: 'history-check', version: '0' });
  await client.connect(clientSide);
  const res = await client.callTool({ name: 'get_history', arguments: { instrument: INSTRUMENT } });
  const content = Array.isArray(res.content) ? res.content : [];
  const text = content[0]?.type === 'text' ? content[0].text : '';
  if (status === 200) {
    const img = content.find((c) => c.type === 'image');
    ok(!res.isError && img?.type === 'image' && pngInfo(Buffer.from(img.data, 'base64'))?.width === 960, `over MCP: ${label}`);
  } else ok(res.isError === true && text.includes('history_unavailable') && !content.some((c) => c.type === 'image'), `over MCP: ${label}: ${text.slice(0, 120)}`);
  await client.close();
}

console.log(`history.check: ${passes} passed, ${failures} failed`);
if (failures) throw new Error(`${failures} check(s) failed`);
