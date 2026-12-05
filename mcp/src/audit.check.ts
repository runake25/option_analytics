// Audit checks: one failing check per finding in .audit/findings-mcp.md. Each message starts with the finding ID.
// Run: cd mcp && node scripts/check.mjs src/audit.check.ts
// Transport findings are in scripts/audit-transport.mjs (they need a running server).
import { buildSnapshot, createMarket, parseIndex, parseModel, parseOptions, type Snapshot } from './market';
import { inputSchema, round, toCallResult, usd, type Ctx } from './contract';
import { FIXTURE_NOW, FIXTURE_SITE, fixtureSnapshot, readFixture } from './testdata';
import { SliceCache } from '../../web/src/vol/smile';
import { TOOLS } from './tools';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
let failures = 0;
let passes = 0;
function ok(cond: unknown, msg: string): void {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);
  if (cond) passes++;
  else failures++;
}
function finding(id: string, body: () => Promise<[boolean, string]> | [boolean, string]): Promise<void> {
  return Promise.resolve()
    .then(body)
    .then(([cond, msg]) => ok(cond, `${id}: ${msg}`))
    .catch((e: unknown) => ok(false, `${id}: threw ${String(e)}`));
}

type Result = { ok: true; data: any; warnings: string[]; as_of: string } | { ok: false; code: string };
function run(snap: Snapshot, name: string, args: Record<string, unknown>, now = FIXTURE_NOW): Result {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  const ctx: Ctx = { snapshot: snap, now, site: FIXTURE_SITE };
  const res = toCallResult(name, snap, tool.run(ctx, inputSchema(tool).parse(args)), now);
  if (res.isError) {
    const first = res.content[0];
    return { ok: false, code: first?.type === 'text' ? JSON.parse(first.text).error.code : '?' };
  }
  const sc: any = res.structuredContent;
  return { ok: true, data: sc.data, warnings: sc.warnings, as_of: sc.as_of };
}

const snap = fixtureSnapshot();
const price = (args: Record<string, unknown>, s = snap, now = FIXTURE_NOW) => run(s, 'price_strategy', { underlying: 'BTC', ...args }, now);
const leg = (side: 'long' | 'short', type: 'call' | 'put', strike: number, size: number, expiry = '25DEC26') => ({ side, type, strike, expiry, size });

// mcp-01: max profit and max loss are read off a 1200-step log grid, so a peak or valley that sits at a strike between
// two grid points is missed. Closed forms: the butterfly's peak is at the middle strike, the straddle's valley at its strike.
await finding('mcp-01-extremum-grid-misses-kink', () => {
  const fly = price({ pricing: 'mark', legs: [leg('long', 'call', 50000, 1), leg('short', 'call', 52000, 2), leg('long', 'call', 54000, 1)] });
  const straddle = price({ pricing: 'mark', legs: [leg('long', 'call', 52000, 1), leg('long', 'put', 52000, 1)] });
  if (!fly.ok || !straddle.ok) return [false, 'both books price'];
  // Butterfly at S = 52000: the 50000 call is worth 2000, the rest 0; net_premium_usd is a credit, negative for a debit.
  const flyMax = 2000 + fly.data.net_premium_usd - fly.data.fees_usd;
  // Straddle at S = 52000: both legs expire worthless, so the loss is the premium plus fees.
  const strLoss = straddle.data.net_premium_usd - straddle.data.fees_usd;
  const a = Math.abs(fly.data.max_profit_usd - flyMax);
  const b = Math.abs(straddle.data.max_loss_usd - strLoss);
  return [a <= 0.03 && b <= 0.03, `butterfly max_profit_usd ${fly.data.max_profit_usd} vs ${flyMax.toFixed(2)} (off ${a.toFixed(2)}); straddle max_loss_usd ${straddle.data.max_loss_usd} vs ${strLoss.toFixed(2)} (off ${b.toFixed(2)})`];
});

// mcp-02: breakevens are interpolated between the same grid points, so a cheap option whose strike falls in the same
// cell as its breakeven reports one below the strike. Closed form for a long call: strike + (premium + fees) / size.
await finding('mcp-02-breakeven-interpolated-across-kink', () => {
  const size = 0.1;
  const r = price({ pricing: 'market', legs: [leg('long', 'call', 67000, size, '5DEC26')] });
  if (!r.ok) return [false, 'prices'];
  const l = r.data.legs[0];
  const exact = 67000 + (l.price_usd * size + l.fee_usd) / size;
  const got = r.data.breakevens_usd[0];
  let worst = 0;
  let bad = 0;
  let n = 0;
  for (const e of snap.markets.BTC.expiries) {
    if (e.summary.time - FIXTURE_NOW < 86_400_000) continue;
    for (const row of e.rows) {
      if (!row.call) continue;
      const p = price({ pricing: 'market', legs: [leg('long', 'call', row.strike, size, e.summary.code)] });
      if (!p.ok) continue;
      n++;
      const pl = p.data.legs[0];
      const err = Math.abs(p.data.breakevens_usd[0] - (row.strike + (pl.price_usd * size + pl.fee_usd) / size));
      if (err > 0.25) bad++;
      worst = Math.max(worst, err);
    }
  }
  return [Math.abs(got - exact) <= 0.25 && bad === 0, `BTC 5DEC26 67000 call breakeven ${got} vs ${exact.toFixed(2)}; ${bad} of ${n} single long calls off by more than $0.25, worst $${worst.toFixed(2)}`];
});

// mcp-03: the tools take `now` from the clock but the snapshot from the last read (served for up to 5 minutes when the
// backend is down, and for 1.5 s otherwise). An expiry whose 08:00 UTC settlement has passed is still listed with
// negative days, and a book can still be priced on it.
await finding('mcp-03-expired-expiry-still-listed-and-priceable', () => {
  const later = FIXTURE_NOW + 3 * 3_600_000; // 08:32 UTC on 2026-12-04, after the 4DEC26 settlement at 08:00
  const sn = run(snap, 'get_market_snapshot', { underlying: 'ETH' }, later);
  const chain = run(snap, 'get_chain', { underlying: 'ETH', expiry: '4DEC26' }, later);
  const strat = run(snap, 'price_strategy', { underlying: 'ETH', legs: [{ side: 'long', type: 'call', strike: 1600, expiry: '4DEC26', size: 1 }] }, later);
  const negative = sn.ok ? sn.data.expiries.filter((e: any) => e.days <= 0).map((e: any) => `${e.expiry_code} ${e.days}d`) : ['?'];
  return [negative.length === 0 && !chain.ok && !strat.ok, `expired expiries listed: [${negative.join(', ')}]; get_chain 4DEC26 ok=${chain.ok}; price_strategy on 4DEC26 ok=${strat.ok}`];
});

// mcp-04: one expiry, one read, four tools, and `forward_usd` is not one number: the snapshot, chain and distribution
// take the first row's underlying_price, the surface takes the median over the expiry's rows (the slice).
await finding('mcp-04-forward-differs-between-tools', () => {
  const diffs: string[] = [];
  for (const u of ['BTC', 'ETH'] as const) {
    const ms = run(snap, 'get_market_snapshot', { underlying: u });
    const vs = run(snap, 'get_vol_surface', { underlying: u });
    if (!ms.ok || !vs.ok) return [false, 'tools run'];
    for (const e of ms.data.expiries) {
      const v = vs.data.expiries.find((x: any) => x.expiry_code === e.expiry_code);
      const c = run(snap, 'get_chain', { underlying: u, expiry: e.expiry_code });
      const d = run(snap, 'get_implied_distribution', { underlying: u, expiry: e.expiry_code });
      const fwds = [e.forward_usd, v?.forward_usd, c.ok ? c.data.forward_usd : undefined, d.ok ? d.data.forward_usd : undefined].filter((x) => x !== undefined);
      if (new Set(fwds).size > 1) diffs.push(`${u} ${e.expiry_code} ${fwds.join('/')}`);
    }
  }
  return [diffs.length === 0, `${diffs.length} expiries with differing forward_usd (snapshot/surface/chain/distribution): ${diffs.slice(0, 3).join('; ')}`];
});

// mcp-05: get_chain prints a floor quote's IV as null ("their IV prints null"; shownIv); price_strategy prints the raw one.
await finding('mcp-05-floor-quote-leg-prints-iv', () => {
  const chain = run(snap, 'get_chain', { underlying: 'BTC', expiry: '4DEC26', detail: 'full' });
  const r = run(snap, 'price_strategy', { underlying: 'BTC', legs: [leg('long', 'put', 40000, 0.1, '4DEC26')] });
  if (!chain.ok || !r.ok) return [false, 'tools run'];
  const row = chain.data.rows.find((x: number[]) => x[0] === 40000);
  const putIv = row[chain.data.columns.indexOf('put_mark_iv')];
  const legIv = r.data.legs[0].mark_iv;
  return [chain.data.floor_quotes.includes('BTC-4DEC26-40000-P') && putIv === null && legIv === null, `BTC-4DEC26-40000-P is a floor quote: get_chain put_mark_iv ${putIv}, price_strategy mark_iv ${legIv}`];
});

// mcp-06: rounding is not symmetric about zero: Math.round rounds ties toward +Infinity, so a credit and the equal debit
// print different magnitudes (round(-0.125, 2) is -0.12, round(0.125, 2) is 0.13).
await finding('mcp-06-rounding-not-symmetric', () => {
  const cases: Array<[number, number]> = [
    [0.125, 2],
    [2.5, 0],
    [0.25, 1],
  ];
  const bad = cases.filter(([v, dp]) => round(-v, dp) !== -round(v, dp)).map(([v, dp]) => `round(${-v},${dp})=${round(-v, dp)} vs -round(${v},${dp})=${-round(v, dp)}`);
  return [bad.length === 0 && usd(-0.125) === -usd(0.125), bad.join('; ')];
});

// mcp-11: the Bates fit is kept when the model endpoint fails, but dropped when it answers 200 with a body that does
// not parse, and the call then says "No Bates fit yet" for a fit that existed a minute ago.
await finding('mcp-11-bates-fit-dropped-on-unparseable-model', async () => {
  const body = (path: string, model: unknown): Response | undefined =>
    path === '/api/options' ? new Response(JSON.stringify(readFixture('options'))) : path === '/api/index-prices' ? new Response(JSON.stringify(readFixture('index-prices'))) : path === '/api/model/BTC' ? new Response(JSON.stringify(model)) : undefined;
  const scenario = async (mode: 'garbage' | 'down'): Promise<boolean> => {
    let clock = FIXTURE_NOW;
    let phase: 'good' | 'bad' = 'good';
    const fake = async (input: string | URL | Request): Promise<Response> => {
      const path = new URL(input instanceof Request ? input.url : input).pathname;
      if (phase === 'bad' && path === '/api/model/BTC') {
        if (mode === 'down') throw new Error('connection refused');
        return new Response(JSON.stringify({ unexpected: true }));
      }
      return body(path, readFixture('model-BTC')) ?? new Response('{"error":"not calibrated"}', { status: 503 });
    };
    const market = createMarket(new URL('http://backend:8080'), { fetch: fake, now: () => clock });
    const first = await market.snapshot();
    if (first.markets.BTC.bates === null) throw new Error('fixture fit did not load');
    phase = 'bad';
    clock += 61_000;
    return (await market.snapshot()).markets.BTC.bates !== null;
  };
  const keptOnDown = await scenario('down');
  const keptOnGarbage = await scenario('garbage');
  return [keptOnDown && keptOnGarbage, `last-good fit kept when the model endpoint is down: ${keptOnDown}; when it returns 200 with an unparseable body: ${keptOnGarbage}`];
});

// mcp-12: a row with no forward (underlying_price 0) passes the row schema. summarizeExpiries takes the expiry's forward
// from the FIRST row, so one such row sets forward_usd to 0 for the whole expiry.
await finding('mcp-12-zero-underlying-price-row-sets-forward', () => {
  const raw = readFixture('options');
  if (!Array.isArray(raw)) return [false, 'fixture is an array'];
  const rows = raw.map((r: unknown) => (isRecord(r) ? { ...r } : r));
  const first = rows.find((r: unknown) => isRecord(r) && r.underlying === 'BTC' && r.expiration === '25DEC26');
  if (!isRecord(first)) return [false, 'fixture has BTC 25DEC26'];
  first.underlying_price = 0;
  const parsed = parseOptions(rows);
  const s = buildSnapshot(
    { ...parsed, index: parseIndex(readFixture('index-prices')), bates: { BTC: parseModel(readFixture('model-BTC')), ETH: null }, fetchedAt: FIXTURE_NOW },
    new SliceCache(),
  );
  const r = run(s, 'get_market_snapshot', { underlying: 'BTC' });
  if (!r.ok) return [false, 'prices'];
  const fwd = r.data.expiries.find((e: any) => e.expiry_code === '25DEC26').forward_usd;
  return [Math.abs(fwd / s.markets.BTC.index - 1) < 0.01, `25DEC26 forward_usd ${fwd} with the index at ${s.markets.BTC.index}; ${parsed.dropped} rows dropped`];
});

// mcp-13: as_of is the newest row timestamp, so one row stamped in the future turns the stale_quotes warning off for the
// whole read, and as_of reports a time that has not happened.
await finding('mcp-13-one-future-timestamp-hides-stale-quotes', () => {
  const raw = readFixture('options');
  if (!Array.isArray(raw)) return [false, 'fixture is an array'];
  const rows = raw.map((r: unknown, i: number) => (isRecord(r) && i === 0 ? { ...r, timestamp: '2099-01-01T00:00:00.000Z' } : r));
  const parsed = parseOptions(rows);
  const s = buildSnapshot(
    { ...parsed, index: parseIndex(readFixture('index-prices')), bates: { BTC: null, ETH: null }, fetchedAt: FIXTURE_NOW },
    new SliceCache(),
  );
  const now = FIXTURE_NOW + 10 * 60_000; // every other quote is 10 minutes old
  const r = run(s, 'get_market_snapshot', { underlying: 'BTC' }, now);
  if (!r.ok) return [false, 'prices'];
  return [r.warnings.includes('stale_quotes') && Date.parse(r.as_of) <= now, `as_of ${r.as_of}, warnings [${r.warnings.join(', ')}] with 979 of 980 quotes 10 minutes old`];
});

console.log(`audit.check: ${passes} passed, ${failures} failed`);
if (failures) throw new Error(`${failures} check(s) failed`);
