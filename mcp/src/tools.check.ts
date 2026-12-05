import { readdirSync } from 'node:fs';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { scenarioMatrix } from '../../web/src/features/builder/logic';
import { analyze, PAYOFF_SCAN, valueBook, type Leg } from '../../web/src/position/model';
import { belowProb, isDensitySlice } from '../../web/src/vol/density';
import { bound, envelopeShape, inputSchema, prob, toCallResult, usd, type Ctx } from './contract';
import { createServer } from './server';
import { FIXTURE_NOW, FIXTURE_SITE, fixtureSnapshot } from './testdata';
import { TOOLS } from './tools';
import { priceStrategy } from './tools/price_strategy';

let failures = 0;
let passes = 0;
function ok(cond: unknown, msg: string): void {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);
  if (cond) passes++;
  else failures++;
}

const snap = fixtureSnapshot();
const ctx: Ctx = { snapshot: snap, now: FIXTURE_NOW, site: FIXTURE_SITE };

function call(name: string, args: Record<string, unknown>): CallToolResult {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  return toCallResult(name, snap, tool.run(ctx, inputSchema(tool).parse(args)), FIXTURE_NOW);
}

const SUFFIXES = ['_usd', '_iv', '_prob', '_ratio', '_pct', '_days', '_coins', '_contracts', '_vol_pts', '_strike', '_delta', '_per_usd'];
const UNITLESS = new Set(['strike', 'size', 'n', 'days', 'delta', 'value']);

function unitProblems(key: string, v: unknown, out: string[]): string[] {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) out.push(`${key} is not finite`);
    if (!UNITLESS.has(key) && !SUFFIXES.some((s) => key.endsWith(s))) out.push(`${key} has no unit suffix`);
    if (key.endsWith('_iv') && v > 5) out.push(`${key} = ${v} is not a decimal vol`);
    if (key.endsWith('_prob') && !(v >= 0 && v <= 1)) out.push(`${key} = ${v} is not a probability`);
  } else if (Array.isArray(v)) {
    for (const x of v) unitProblems(key, x, out);
  } else if (typeof v === 'object' && v !== null) {
    const entries = Object.entries(v);
    const columns = 'columns' in v && Array.isArray(v.columns) ? v.columns : null;
    for (const [k, x] of entries) {
      if (k === 'rows' && columns && Array.isArray(x)) {
        for (const row of x) if (Array.isArray(row)) row.forEach((cell: unknown, i) => unitProblems(String(columns[i]), cell, out));
      } else unitProblems(k, x, out);
    }
  }
  return out;
}

const bearCall = [
  { side: 'short', type: 'call', strike: 55000, expiry: '25DEC26', size: 0.1 },
  { side: 'long', type: 'call', strike: 60000, expiry: '25DEC26', size: 0.1 },
];
const ironCondor = [
  { side: 'long', type: 'put', strike: 45000, expiry: '25DEC26', size: 0.1 },
  { side: 'short', type: 'put', strike: 50000, expiry: '25DEC26', size: 0.1 },
  { side: 'short', type: 'call', strike: 58000, expiry: '25DEC26', size: 0.1 },
  { side: 'long', type: 'call', strike: 62000, expiry: '25DEC26', size: 0.1 },
];
const strangle16 = [
  { side: 'short', type: 'put', delta: -0.16, expiry: '25DEC26', size: 0.1 },
  { side: 'short', type: 'call', delta: 0.16, expiry: '25DEC26', size: 0.1 },
];
const coveredCall = [
  { side: 'long', type: 'underlying', size: 1 },
  { side: 'short', type: 'call', strike: 60000, expiry: '25DEC26', size: 1 },
];
const CASES: Array<{ tool: string; args: Record<string, unknown> }> = [
  { tool: 'get_market_snapshot', args: { underlying: 'BTC' } },
  { tool: 'get_market_snapshot', args: { underlying: 'ETH' } },
  { tool: 'get_chain', args: { underlying: 'BTC' } },
  { tool: 'get_chain', args: { underlying: 'ETH', expiry: '2026-12-25' } },
  { tool: 'get_chain', args: { underlying: 'BTC', expiry: '29JAN27', strike_min: 50000, strike_max: 60000 } },
  { tool: 'get_chain', args: { underlying: 'BTC', expiry: '26MAR27', detail: 'full' } },
  { tool: 'get_vol_surface', args: { underlying: 'BTC' } },
  { tool: 'get_vol_surface', args: { underlying: 'ETH', detail: 'full' } },
  { tool: 'price_strategy', args: { underlying: 'BTC', name: 'Bear call 55/60', legs: bearCall } },
  { tool: 'price_strategy', args: { underlying: 'BTC', legs: ironCondor } },
  { tool: 'price_strategy', args: { underlying: 'BTC', legs: ironCondor, pricing: 'mark', detail: 'full' } },
  { tool: 'view_position', args: { underlying: 'BTC', name: 'Covered call', legs: coveredCall } },
  { tool: 'price_strategy', args: { underlying: 'ETH', legs: [{ side: 'short', type: 'call', strike: 1700, expiry: '25DEC26', size: 1 }] } },
  { tool: 'price_strategy', args: { underlying: 'BTC', name: 'Covered call', legs: coveredCall } },
  { tool: 'price_strategy', args: { underlying: 'BTC', name: '16-delta strangle', legs: strangle16 } },
  {
    tool: 'price_strategy',
    args: {
      underlying: 'BTC',
      legs: [
        { side: 'short', type: 'call', strike: 55000, expiry: '25DEC26', size: 0.1 },
        { side: 'long', type: 'call', strike: 55000, expiry: '29JAN27', size: 0.1 },
      ],
    },
  },
  { tool: 'get_implied_distribution', args: { underlying: 'BTC', levels: [45000, 60000, 120000] } },
  { tool: 'get_implied_distribution', args: { underlying: 'ETH', expiry: '4DEC26' } },
];

for (const { tool, args } of CASES) {
  const label = `${tool} ${JSON.stringify(args).slice(0, 70)}`;
  const res = call(tool, args);
  const sc = res.structuredContent;
  const def = TOOLS.find((t) => t.name === tool);
  if (res.isError || !sc || !def) {
    ok(false, `${label}: ran without error ${JSON.stringify(res.content)}`);
    continue;
  }
  const parsed = z.object(envelopeShape(tool, def.data)).safeParse(sc);
  ok(parsed.success, `${label}: matches its published output schema${parsed.success ? '' : ` ${parsed.error.message}`}`);
  const problems = unitProblems('envelope', sc, []);
  ok(problems.length === 0, `${label}: every number is finite and named with its unit${problems.length ? ` ${problems.join('; ')}` : ''}`);
  const tokens = Math.round(JSON.stringify(sc).length / 4);
  const budget = args.detail === 'full' ? 8000 : 2000;
  ok(tokens < budget, `${label}: ${tokens} tokens, under ${budget}`);
  ok(('links' in sc) === (tool === 'price_strategy' || tool === 'view_position'), `${label}: a Builder link exactly when a book was priced`);
  console.log(`      summary: ${String(sc.summary)}`);
  if (Array.isArray(sc.warnings) && sc.warnings.length) console.log(`      warnings: ${sc.warnings.join(', ')}`);
}

const PricedEnvelope = z.object(envelopeShape('price_strategy', priceStrategy.data));

function builderParity(name: string, args: Record<string, unknown>, legs: Leg[]): void {
  const priced = PricedEnvelope.safeParse(call('price_strategy', args).structuredContent);
  const m = snap.markets.BTC;
  const value = valueBook(legs, m.byName, { BTC: m.index }, 'market', 'BTC', FIXTURE_NOW);
  const a = analyze(value.active, value.spot, value.linear, FIXTURE_NOW);
  if (!a || !priced.success) {
    ok(false, `${name}: priced`);
    return;
  }
  const d = priced.data.data;
  const expected = [usd(-value.netCost), usd(value.fees), bound(a.maxProfit), bound(a.maxLoss), a.breakevens.map(usd), a.pop === null ? null : prob(a.pop)];
  const got = [d.net_premium_usd, d.fees_usd, d.max_profit_usd, d.max_loss_usd, d.breakevens_usd, d.pop_flat_prob];
  ok(
    JSON.stringify(got) === JSON.stringify(expected),
    `${name}: credit, fees, max profit, max loss, breakevens and pop_flat_prob equal the Builder's to the cent ${JSON.stringify(got)}`,
  );
  const grid = scenarioMatrix(value.active, value.spot, FIXTURE_NOW, value.linear).map((row) => row.map(usd));
  ok(JSON.stringify(d.scenarios.pnl_usd) === JSON.stringify(grid), `${name}: the 9 × 5 scenario grid equals scenarioMatrix's to the cent`);
  ok(d.net_premium_usd > 0, `${name}: a credit structure reads as a positive premium`);
}
const legsOf = (spec: typeof ironCondor): Leg[] =>
  spec.map((l) => ({ instrument: `BTC-${l.expiry}-${l.strike}-${l.type === 'call' ? 'C' : 'P'}`, side: l.side === 'long' ? 1 : -1, qty: l.size }));
builderParity('bear call spread', { underlying: 'BTC', legs: bearCall }, legsOf(bearCall));
builderParity('iron condor', { underlying: 'BTC', legs: ironCondor }, legsOf(ironCondor));

const dec25 = snap.markets.BTC.byExpiry.get('25DEC26')?.slice() ?? null;
const CELL = Math.log(PAYOFF_SCAN.hi / PAYOFF_SCAN.lo) / PAYOFF_SCAN.steps;
function sviPop(name: string, args: Record<string, unknown>, profitMass: (below: (K: number) => number, be: number[]) => number): void {
  const priced = PricedEnvelope.safeParse(call('price_strategy', args).structuredContent);
  if (!dec25 || !isDensitySlice(dec25) || !priced.success) {
    ok(false, `${name}: priced on an arbitrage-free 25DEC26 slice`);
    return;
  }
  const below = (K: number) => belowProb(dec25, K);
  const d = priced.data.data;
  const mass = profitMass(below, d.breakevens_usd);
  const tol = d.breakevens_usd.reduce((t, be) => t + below(be * Math.exp(CELL)) - below(be * Math.exp(-CELL)), 1e-4);
  const diff = Math.abs((d.pop_prob ?? NaN) - mass);
  ok(
    d.pop_method === 'svi' && diff <= tol,
    `${name}: pop_prob ${d.pop_prob} is the SVI mass of the profit region ${mass.toFixed(4)} (off by ${diff.toFixed(4)}; the grid cells at the breakevens bound it at ${tol.toFixed(4)}); flat ${d.pop_flat_prob}`,
  );
}
sviPop('bear call spread', { underlying: 'BTC', legs: bearCall }, (below, [be]) => below(be));
sviPop('iron condor', { underlying: 'BTC', legs: ironCondor }, (below, [lo, hi]) => below(hi) - below(lo));

const daily = PricedEnvelope.safeParse(call('price_strategy', { underlying: 'ETH', legs: [{ side: 'long', type: 'call', strike: 1600, expiry: '4DEC26', size: 1 }] }).structuredContent);
ok(
  daily.success &&
    daily.data.data.pop_method === 'flat_lognormal' &&
    daily.data.data.pop_prob === daily.data.data.pop_flat_prob &&
    daily.data.warnings.includes('distribution_lognormal_fallback: 4DEC26'),
  `an expiry with no SVI slice falls back to the flat PoP with a warning: ${daily.success ? JSON.stringify([daily.data.data.pop_method, daily.data.data.pop_prob, daily.data.warnings]) : daily.error.message}`,
);

const shortCall = PricedEnvelope.safeParse(call('price_strategy', { underlying: 'ETH', legs: [{ side: 'short', type: 'call', strike: 1700, expiry: '25DEC26', size: 1 }] }).structuredContent);
ok(shortCall.success && shortCall.data.data.max_loss_usd === 'unbounded', 'a naked short call reports max_loss_usd "unbounded"');

const bad = call('price_strategy', { underlying: 'BTC', legs: [{ side: 'long', type: 'call', strike: 55500, expiry: '25DEC26', size: 0.1 }] });
const first = bad.content[0];
const text = first?.type === 'text' ? first.text : '';
const envelope: unknown = text ? JSON.parse(text) : null;
const errorShape = z.object({ ok: z.literal(false), tool: z.literal('price_strategy'), error: z.object({ code: z.literal('unknown_strike'), message: z.string(), valid: z.array(z.number()).min(1) }) });
ok(
  bad.isError === true && bad.structuredContent === undefined && errorShape.safeParse(envelope).success,
  `an unlisted strike is an isError result with the error envelope as text and no structuredContent: ${text}`,
);

const covered = PricedEnvelope.safeParse(call('price_strategy', { underlying: 'BTC', legs: coveredCall }).structuredContent);
ok(
  covered.success && /: option credit \$[\d,.]+; 1 BTC held, valued at index \$[\d,]+ \(perp taker fee included\); fees /.test(covered.data.summary),
  `a book with coins quotes the option premium apart from the coins held at the index: ${covered.success ? covered.data.summary : covered.error.message}`,
);

const strangle = PricedEnvelope.safeParse(call('price_strategy', { underlying: 'BTC', legs: strangle16 }).structuredContent);
const pickedLegs = strangle.success ? strangle.data.data.legs.map((l) => [l.type, l.strike, l.delta, l.target_delta]) : [];
ok(
  strangle.success &&
    JSON.stringify(pickedLegs.map(([type, strike, , target]) => [type, strike, target])) === JSON.stringify([['put', 40000, -0.16], ['call', 61000, 0.16]]) &&
    strangle.data.summary.includes('Strikes by delta: 16Δ put → 40,000 (Δ −0.13), 16Δ call → 61,000 (Δ 0.17).'),
  `delta legs echo the strike picked, its delta and the target, and the summary names them: ${JSON.stringify(pickedLegs)} ${strangle.success ? strangle.data.summary : ''}`,
);

const twoBadText = (() => {
  const r = call('price_strategy', {
    underlying: 'BTC',
    legs: [
      { side: 'long', type: 'call', strike: 55500, expiry: '25DEC26', size: 0.1 },
      { side: 'short', type: 'call', strike: 62000, expiry: '25DEC26', size: 0.15 },
    ],
  });
  const c = r.content[0];
  return r.isError && c?.type === 'text' ? c.text : '';
})();
const legErrors = z
  .object({ error: z.object({ code: z.literal('unknown_strike'), legs: z.array(z.object({ leg: z.number(), code: z.string(), message: z.string() })).length(2) }) })
  .safeParse(twoBadText ? JSON.parse(twoBadText) : null);
ok(legErrors.success, `two bad legs reach the wire as error.legs, the first on top: ${twoBadText}`);

const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
await createServer({ market: { snapshot: () => Promise.resolve(snap) }, api: new URL('http://localhost:1'), site: FIXTURE_SITE, version: 'check' }).connect(serverSide);
const client = new Client({ name: 'tools-check', version: '0' });
await client.connect(clientSide);
const { tools: listed } = await client.listTools();
const open = listed.filter((t) => t.inputSchema.additionalProperties !== false).map((t) => t.name);
ok(listed.length === TOOLS.length && open.length === 0, `every published input schema has additionalProperties false${open.length ? `; not: ${open.join(', ')}` : ''}`);
const legItems = JSON.stringify(listed.find((t) => t.name === 'price_strategy')?.inputSchema.properties?.legs ?? {});
ok((legItems.match(/"additionalProperties":false/g) ?? []).length >= 2, 'both price_strategy leg shapes publish additionalProperties false');

const textOf = (r: Awaited<ReturnType<typeof client.callTool>>): string => {
  const c = Array.isArray(r.content) ? r.content[0] : undefined;
  return typeof c === 'object' && c !== null && 'text' in c && typeof c.text === 'string' ? c.text : '';
};
const misspelt = await client.callTool({ name: 'get_chain', arguments: { underlying: 'BTC', expiration: '25DEC26' } });
ok(misspelt.isError === true && textOf(misspelt).includes('"expiration"'), `an unknown key is rejected and named: ${textOf(misspelt)}`);
const legKey = await client.callTool({
  name: 'price_strategy',
  arguments: { underlying: 'BTC', legs: [{ side: 'long', type: 'call', strike: 55000, expiry: '25DEC26', size: 0.1, qty: 1 }] },
});
ok(legKey.isError === true && textOf(legKey).includes('"qty"') && textOf(legKey).includes('legs[0]'), `an unknown key in a leg is rejected and named with its leg: ${textOf(legKey)}`);
const pick = (leg: Record<string, unknown>) =>
  client.callTool({ name: 'price_strategy', arguments: { underlying: 'BTC', legs: [{ side: 'short', type: 'put', expiry: '25DEC26', size: 0.1, ...leg }] } });
const both = await pick({ strike: 40000, delta: -0.16 });
const neither = await pick({});
const wrongSign = await pick({ delta: 0.16 });
ok(
  both.isError === true && neither.isError === true && textOf(both).includes('Give exactly one of strike or delta') && textOf(neither).includes('Give exactly one of strike or delta'),
  `an option leg takes exactly one of strike or delta: ${textOf(both)} | ${textOf(neither)}`,
);
ok(wrongSign.isError === true && textOf(wrongSign).includes('a put delta in (-1, 0)'), `a put delta must be negative: ${textOf(wrongSign)}`);
const huge = await client.callTool({ name: 'get_implied_distribution', arguments: { underlying: 'BTC', levels: [1e9] } });
ok(huge.isError === true, `a price level over $10,000,000 is rejected: ${textOf(huge)}`);
await client.close();

const files = readdirSync('src/tools')
  .filter((f) => f.endsWith('.ts') && f !== 'index.ts')
  .map((f) => f.replace(/\.ts$/, ''))
  .sort();
ok(files.join() === TOOLS.map((t) => t.name).sort().join(), `every file in src/tools is registered under its own name: ${files.join(', ')}`);

console.log(`tools.check: ${passes} passed, ${failures} failed`);
if (failures) throw new Error(`${failures} check(s) failed`);
