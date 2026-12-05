/* Audit checks for the smile slice and the risk-neutral CDF built on it. Run:
 *   npx esbuild src/vol/smile.check.ts --bundle --platform=node --outfile=/tmp/smilecheck.js && node /tmp/smilecheck.js
 * Each test is named after its finding in .audit/findings-webmath.md and fails until the bug is fixed.
 */
import { belowProb, isDensitySlice } from './density';
import { buildSlice, type QuoteIn } from './smile';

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

const F = 60_000;
const DAYS = 7;
// A 7-day BTC smile near 80% vol (strike, mark IV, bid IV, ask IV, vega). Puts below the forward, calls from it up.
const ROWS: Array<[number, number, number, number, number]> = [
  [49500, 83.92, 82.92, 84.92, 27.1],
  [50500, 82.33, 81.33, 83.33, 30.05],
  [52000, 81.01, 80.01, 82.01, 32.79],
  [53500, 80.82, 79.82, 81.82, 35.22],
  [55000, 80.61, 79.61, 81.61, 37.24],
  [56500, 79.58, 78.58, 80.58, 38.75],
  [58500, 79.16, 78.16, 80.16, 39.68],
  [60000, 78.74, 77.74, 79.74, 40.0],
  [61500, 79.03, 78.03, 80.03, 39.68],
  [63500, 77.71, 76.71, 78.71, 38.75],
  [65500, 77.97, 76.97, 78.97, 37.24],
  [67000, 78.83, 77.83, 79.83, 35.22],
  [69000, 77.94, 76.94, 78.94, 32.79],
  [71000, 77.6, 76.6, 78.6, 30.05],
  [73000, 78.27, 77.27, 79.27, 27.1],
];
const quotes: QuoteIn[] = ROWS.map(([strike, mark, bid, ask, vega]) => ({
  instrument_name: `BTC-25DEC26-${strike}-${strike >= F ? 'C' : 'P'}`,
  underlying: 'BTC',
  expiration: '25DEC26',
  strike,
  option_type: strike >= F ? 'call' : 'put',
  underlying_price: F,
  mark_iv: mark,
  bid_iv: bid,
  ask_iv: ask,
  vega,
  days_to_expiry: DAYS,
}));

test('webmath-21: a slice accepted as a density slice has a non-decreasing CDF over the whole payoff scan range', () => {
  // density.ts: "The CDF is monotone only where g(k) >= 0, which butterflyCheck tests, hence DensitySlice".
  // buildSlice checks g(k) only on [kLo - 0.1, kHi + 0.1], but analyze() integrates the CDF over 0.02 x to 4 x spot
  // (PAYOFF_SCAN) and quantile() searches k in [-5, 5].
  const s = buildSlice('25DEC26', quotes);
  expect(s !== null && isDensitySlice(s), 'the fixture slice should fit and pass the butterfly check inside its band');
  if (s === null || !isDensitySlice(s)) return;
  let prev = 0;
  let worst = 0;
  let at = 0;
  const lo = Math.log(0.02);
  const hi = Math.log(4);
  for (let i = 0; i <= 1200; i++) {
    const K = F * Math.exp(lo + ((hi - lo) * i) / 1200);
    const p = belowProb(s, K);
    if (p - prev < worst) {
      worst = p - prev;
      at = K;
    }
    prev = p;
  }
  expect(worst >= -1e-9, `P(S < K) falls by ${(-worst).toExponential(2)} between neighbouring strikes near K = ${at.toFixed(0)} (${((at / F - 1) * 100).toFixed(0)}% from the forward): a negative density, outside the checked band [${s.kLo.toFixed(2)}, ${s.kHi.toFixed(2)}] +/- 0.1`);
});

console.log(`smile.check: ${passed} passed, ${failed} failed`);
if (failed) throw new Error(`${failed} check(s) failed`);
