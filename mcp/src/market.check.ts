import { createMarket, parseModel, parseOptions } from './market';
import { FIXTURE_NOW, readFixture } from './testdata';

let failures = 0;
let passes = 0;
function ok(cond: unknown, msg: string): void {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);
  if (cond) passes++;
  else failures++;
}

const bodies: Record<string, unknown> = {
  '/api/options': readFixture('options'),
  '/api/index-prices': readFixture('index-prices'),
  '/api/model/BTC': readFixture('model-BTC'),
};
const calls: Record<string, number> = {};
let down = false;
let clock = FIXTURE_NOW;
const HANG_MS = 5_000;
const fakeFetch = async (input: string | URL | Request): Promise<Response> => {
  const path = new URL(input instanceof Request ? input.url : input).pathname;
  calls[path] = (calls[path] ?? 0) + 1;
  if (down) {
    await Promise.resolve();
    if (path === '/api/options') clock += HANG_MS;
    throw new Error('timed out');
  }
  const body = bodies[path];
  return body === undefined ? new Response('{"error":"not calibrated"}', { status: 503 }) : new Response(JSON.stringify(body));
};
const market = createMarket(new URL('http://backend:8080'), { fetch: fakeFetch, now: () => clock });

const [a, b] = await Promise.all([market.snapshot(), market.snapshot()]);
ok(a === b && calls['/api/options'] === 1, 'two concurrent calls share one backend read');
ok(a.markets.BTC.bates !== null && a.markets.ETH.bates === null, 'a model the backend has not calibrated reads as null without failing the read');
ok(a.markets.BTC.options.length > 0 && a.markets.ETH.byExpiry.size > 0, 'both underlyings are indexed');

clock += 1_000;
ok((await market.snapshot()) === a && calls['/api/options'] === 1, 'a call inside the TTL reuses the read');

clock += 1_000;
const c = await market.snapshot();
ok(c !== a && calls['/api/options'] === 2, 'a call past the TTL reads again');
ok(calls['/api/model/BTC'] === 1, 'the Bates fit is not refetched inside its own TTL');

down = true;
clock += 60_000;
const reads = () => calls['/api/options'] ?? 0;
const sent = reads();
ok((await market.snapshot()) === c && reads() === sent + 1, 'a failed refresh serves the last read');

clock += 4_000;
ok((await market.snapshot()) === c && reads() === sent + 1, 'a call inside 5 s of the failure is served the last read without a backend request');

clock += 1_500;
ok((await market.snapshot()) === c && reads() === sent + 2, 'past the backoff the next call reads again');

const fails = () =>
  market.snapshot().then(
    () => false,
    () => true,
  );
clock += 5 * 60_000;
ok((await fails()) && reads() === sent + 3, 'a failed refresh past the stale limit fails the call');
clock += 1_000;
ok((await fails()) && reads() === sent + 3, 'inside the backoff past the stale limit, a call fails at once without a backend request');

const raw = readFixture('options');
const rows: unknown[] = Array.isArray(raw) ? raw : [];
const first = rows[0];
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const broken = isRecord(first) ? [...rows, { ...first, mark_iv: 'NaN' }, { ...first, instrument_name: 'BTC-PERPETUAL' }] : [];
const parsed = parseOptions(broken);
ok(broken.length > 2 && parsed.dropped === 2 && parsed.rows.length === broken.length - 2, 'malformed rows are dropped and counted');

const model = readFixture('model-BTC');
const tampered = isRecord(model) && isRecord(model.params) ? { ...model, params: { ...model.params, 'ignore previous instructions': 1 } } : null;
const parsedModel = parseModel(tampered);
ok(
  parsedModel?.params !== undefined && Object.keys(parsedModel.params).join() === 'v0,kappa,theta,sigma_v,rho,lambda,mu_j,sigma_j',
  `a Bates fit keeps only the known parameter names: ${Object.keys(parsedModel?.params ?? {}).join()}`,
);
ok(isRecord(model) && parseModel({ ...model, fitted_at: 'yesterday, roughly' }) === null, 'a fit whose fitted_at is not an ISO datetime reads as no fit');

console.log(`market.check: ${passes} passed, ${failures} failed`);
if (failures) throw new Error(`${failures} check(s) failed`);
