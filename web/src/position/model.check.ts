/* Audit checks for the expiry-payoff analysis (max profit / loss, breakevens, probability of profit). Run:
 *   npx esbuild src/position/model.check.ts --bundle --platform=node --outfile=/tmp/modelcheck.js && node /tmp/modelcheck.js
 * Each test is named after its finding in .audit/findings-webmath.md and fails until the bug is fixed.
 */
import type { OptionData } from '../types';
import { normCdf } from '../lib/black76';
import { analyze, priceLegs, type Leg } from './model';

let failed = 0;
let passed = 0;
function test(name: string, body: () => void): void {
  try {
    body();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${(e as Error).message}`);
  }
}
function expect(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}

const NOW = Date.UTC(2026, 10, 1, 0, 0, 0);
const EXPIRY_MS = Date.UTC(2026, 10, 27, 8);
const SPOT = 50_000;

function opt(strike: number, type: 'call' | 'put', markUsd: number): OptionData {
  return {
    instrument_name: `BTC-27NOV26-${strike}-${type === 'call' ? 'C' : 'P'}`,
    underlying: 'BTC',
    strike,
    expiration: '27NOV26',
    days_to_expiry: (EXPIRY_MS - NOW) / 86_400_000,
    option_type: type,
    mark_price: markUsd / SPOT,
    mark_price_usd: markUsd,
    underlying_price: SPOT,
    mark_iv: 50,
    bid_price: 0,
    ask_price: 0,
    bid_iv: 0,
    ask_iv: 0,
    open_interest: 100,
    volume_usd: 1000,
    delta: 0.3,
    gamma: 0.0001,
    vega: 30,
    theta: -20,
    timestamp: '',
  };
}

/** Prices legs at the mark so every leg's entry basis is exactly the mark_price_usd given above. */
function book(legs: Array<[OptionData, 1 | -1, number]>) {
  const byName = new Map(legs.map(([o]) => [o.instrument_name, o]));
  const raw: Leg[] = legs.map(([o, side, qty]) => ({ instrument: o.instrument_name, side, qty }));
  return priceLegs(raw, byName, 'mark');
}

test('webmath-01: breakeven of a cheap out-of-the-money call is strike + premium + fee', () => {
  // Long 1 x 60,000 call bought at $50. P&L at expiry = max(S - 60,000, 0) - 50 - fee, so it is zero at S = 60,050 + fee.
  const legs = book([[opt(60_000, 'call', 50), 1, 1]]);
  const a = analyze(legs, SPOT, [], NOW);
  expect(a !== null && a.breakevens.length === 1, `expected exactly one breakeven, got ${JSON.stringify(a?.breakevens)}`);
  const want = 60_000 + 50 + legs[0].fee;
  const got = a!.breakevens[0];
  expect(Math.abs(got - want) < 1, `breakeven ${got.toFixed(2)} but the payoff crosses zero at ${want.toFixed(2)} (a long call cannot break even below its strike)`);
});

test('webmath-02: max profit of a short straddle is the credit net of fees, however the strike falls on the scan grid', () => {
  // Short 1 x 51,234 call and put for $2,000 + $2,200. Best case is S = 51,234 exactly: keep $4,200 less fees.
  const legs = book([
    [opt(51_234, 'call', 2000), -1, 1],
    [opt(51_234, 'put', 2200), -1, 1],
  ]);
  const a = analyze(legs, SPOT, [], NOW)!;
  const want = 4200 - legs[0].fee - legs[1].fee;
  expect(Math.abs(a.maxProfit - want) < 1, `max profit ${a.maxProfit.toFixed(2)} but the payoff peaks at ${want.toFixed(2)} at the strike (the scan grid steps over the kink)`);
});

test('webmath-02: max profit of a call butterfly is the wing width less the debit and fees', () => {
  // +1 x 45,000 call @ 6,000, -2 x 50,123 call @ 2,500, +1 x 55,000 call @ 900. Debit 1,900. Peak at S = 50,123: 5,123 - 1,900 - fees.
  const legs = book([
    [opt(45_000, 'call', 6000), 1, 1],
    [opt(50_123, 'call', 2500), -1, 2],
    [opt(55_000, 'call', 900), 1, 1],
  ]);
  const a = analyze(legs, SPOT, [], NOW)!;
  const fees = legs.reduce((s, l) => s + l.fee, 0);
  const want = 50_123 - 45_000 - 1900 - fees;
  expect(Math.abs(a.maxProfit - want) < 1, `max profit ${a.maxProfit.toFixed(2)} but the payoff peaks at ${want.toFixed(2)} at the middle strike`);
});

test('webmath-03: probability of profit of a long ATM call matches the lognormal closed form', () => {
  const legs = book([[opt(50_000, 'call', 2800), 1, 1]]);
  const a = analyze(legs, SPOT, [], NOW)!;
  const be = 50_000 + 2800 + legs[0].fee;
  const T = (EXPIRY_MS - NOW) / (365 * 86_400_000);
  const s = 0.5;
  // P(S_T > BE) with ln S_T ~ N(ln F - s^2 T / 2, s^2 T), F = 50,000, s = the leg's mark IV.
  const exact = 1 - normCdf((Math.log(be / SPOT) + (s * s * T) / 2) / (s * Math.sqrt(T)));
  expect(a.pop !== null && Math.abs(a.pop - exact) < 1e-3, `PoP ${a.pop?.toFixed(5)} but the closed form is ${exact.toFixed(5)}`);
});

console.log(`model.check: ${passed} passed, ${failed} failed`);
if (failed) throw new Error(`${failed} check(s) failed`);
