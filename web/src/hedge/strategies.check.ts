/* Audit checks for the strategy templates and hedge text helpers. Run:
 *   npx esbuild src/hedge/strategies.check.ts --bundle --platform=node --outfile=/tmp/stratcheck.js && node /tmp/stratcheck.js
 * Each test is named after its finding in .audit/findings-webmath.md and fails until the bug is fixed.
 */
import type { OptionData } from '../types';
import { black76 } from '../lib/black76';
import { fmtUsd } from './common';
import { solveStrategy } from './strategies';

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
const EXPIRY = '27NOV26';
const EXPIRY_MS = Date.UTC(2026, 10, 27, 8);
const F = 50_000;

/** A two-sided, liquid BTC chain on one expiry at the given strikes, priced by Black-76 at a flat 50% vol. */
function makeChain(strikes: number[]): OptionData[] {
  const T = (EXPIRY_MS - NOW) / (365 * 86_400_000);
  const out: OptionData[] = [];
  for (const K of strikes) {
    for (const type of ['call', 'put'] as const) {
      const px = Math.max(black76(F, K, T, 0.5, type === 'call'), 5);
      out.push({
        instrument_name: `BTC-${EXPIRY}-${K}-${type === 'call' ? 'C' : 'P'}`,
        underlying: 'BTC',
        strike: K,
        expiration: EXPIRY,
        days_to_expiry: T * 365,
        option_type: type,
        mark_price: px / F,
        mark_price_usd: px,
        underlying_price: F,
        mark_iv: 50,
        bid_price: (px * 0.99) / F,
        ask_price: (px * 1.01) / F,
        bid_iv: 49,
        ask_iv: 51,
        open_interest: 100,
        volume_usd: 1000,
        delta: type === 'call' ? 0.5 : -0.5,
        gamma: 0.0001,
        vega: 30,
        theta: -20,
        timestamp: '',
      });
    }
  }
  return out;
}

const dense = makeChain([40_000, 42_500, 45_000, 47_500, 50_000, 52_500, 55_000, 57_500, 60_000]);

test('webmath-04: a size below half the minimum order never produces zero-quantity legs', () => {
  // Contract (StrategyOpts.qty): "1 coin, or the minimum order size if larger". BTC minimum is 0.1.
  for (const qty of [0.04, 0]) {
    const r = solveStrategy('straddle', dense, 'BTC', EXPIRY, { now: NOW, qty });
    expect(!('error' in r), `unexpected error for qty ${qty}`);
    if ('error' in r) return;
    const q = r.legs.map((l) => l.qty);
    expect(q.every((x) => x >= 0.1 - 1e-9), `qty ${qty} gave leg sizes ${JSON.stringify(q)}; each leg must be at least the 0.1 BTC minimum`);
  }
  const held = solveStrategy('protective-put', dense, 'BTC', EXPIRY, { now: NOW, spotQty: 0.04 });
  expect(!('error' in held) && held.legs[0].qty >= 0.1 - 1e-9, `protective put sized for 0.04 coins has qty ${'error' in held ? held.error : held.legs[0].qty}`);
});

test('webmath-05: a butterfly with a wider upper wing is not described as losing at most its debit', () => {
  // Strikes 48,000 / 50,000 / 60,000 only: no symmetric wings, so the template buys 48,000, sells 2 x 50,000, buys 60,000.
  // Payoff above 60,000 = (S-48,000) - 2(S-50,000) + (S-60,000) = -8,000 per contract, on top of the debit paid.
  const sparse = makeChain([48_000, 50_000, 60_000]);
  const r = solveStrategy('butterfly', sparse, 'BTC', EXPIRY, { now: NOW });
  expect(!('error' in r), `unexpected error ${'error' in r ? r.error : ''}`);
  if ('error' in r) return;
  const call = (K: number) => r.legs.find((l) => l.instrument.includes(`-${K}-C`));
  const payoffAt = (S: number) => r.legs.reduce((s, l) => s + l.side * l.qty * Math.max(S - Number(l.instrument.split('-')[2]), 0), 0);
  expect(!!call(48_000) && !!call(50_000) && !!call(60_000), `unexpected legs ${r.legs.map((l) => l.instrument).join(', ')}`);
  const worstPnl = Math.min(...[0, 48_000, 50_000, 60_000, 1e9].map(payoffAt)) - r.metrics.netCostUsd;
  const claimsDebitIsMax = /most you can lose/.test(r.rationale);
  expect(!claimsDebitIsMax || worstPnl >= -r.metrics.netCostUsd - 1e-6, `rationale says the debit ($${r.metrics.netCostUsd.toFixed(0)}) is the most you can lose, but the legs lose $${(-worstPnl).toFixed(0)} at expiry above 60,000`);
});

test('webmath-06: hedge text never prints a signed zero ("-$0")', () => {
  // The repo's own money() / fixed() promise "never -0.00"; fmtUsd feeds every hedge rationale and warning.
  expect(fmtUsd(-0.4) === '$0' || fmtUsd(-0.4) === '+$0', `fmtUsd(-0.4) = "${fmtUsd(-0.4)}"; a value that rounds to zero must be unsigned`);
});

console.log(`strategies.check: ${passed} passed, ${failed} failed`);
if (failed) throw new Error(`${failed} check(s) failed`);
