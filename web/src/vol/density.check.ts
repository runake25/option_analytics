import { black76 } from '../lib/black76';
import { cdf, lognormal } from '../features/builder/distribution';
import { belowProb, isDensitySlice, quantile } from './density';
import { buildSlice, type QuoteIn, type Slice } from './smile';
import { butterflyCheck, sviIv } from './svi';

let failures = 0;
let passes = 0;
function ok(cond: unknown, msg: string): void {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);
  if (cond) passes++;
  else failures++;
}

const F = 51767.72;
const DAYS = 21.1024;
const QUOTES: Array<[number, 'C' | 'P', number, number, number, number]> = [
  [35000, 'P', 120.85, 120.0, 121.6, 16.31],
  [40000, 'P', 104.75, 103.7, 105.7, 25.64],
  [45000, 'P', 90.96, 90.2, 91.5, 37.49],
  [50000, 'P', 79.21, 78.4, 79.5, 47.78],
  [52000, 'C', 75.09, 74.7, 75.2, 49.55],
  [54000, 'C', 71.69, 70.9, 72.0, 49.02],
  [55000, 'C', 70.22, 69.6, 70.7, 47.82],
  [56000, 'C', 68.86, 68.4, 69.6, 45.98],
  [58000, 'C', 66.41, 66.3, 66.9, 40.67],
  [59000, 'C', 65.55, 65.3, 66.0, 37.46],
  [60000, 'C', 65.34, 64.2, 64.9, 34.28],
  [61000, 'C', 65.14, 63.6, 65.3, 31.04],
  [62000, 'C', 64.82, 63.1, 65.0, 27.73],
  [64000, 'C', 64.9, 62.6, 65.0, 21.85],
  [65000, 'C', 65.55, 63.2, 65.9, 19.55],
  [66000, 'C', 65.31, 63.9, 65.4, 16.9],
  [67000, 'C', 65.54, 64.4, 65.5, 14.76],
  [68000, 'C', 65.99, 65.3, 66.9, 12.95],
  [70000, 'C', 67.65, 67.4, 68.4, 10.3],
  [72000, 'C', 70.05, 68.9, 71.3, 8.57],
];
const quotes: QuoteIn[] = QUOTES.map(([strike, cp, mark, bid, ask, vega]) => ({
  instrument_name: `BTC-25DEC26-${strike}-${cp}`,
  underlying: 'BTC',
  expiration: '25DEC26',
  strike,
  option_type: cp === 'C' ? 'call' : 'put',
  underlying_price: F,
  mark_iv: mark,
  bid_iv: bid,
  ask_iv: ask,
  vega,
  days_to_expiry: DAYS,
}));

const fitted = buildSlice('25DEC26', quotes);
ok(fitted && isDensitySlice(fitted), 'the fixture slice fits without butterfly arbitrage');
if (fitted && isDensitySlice(fitted)) {
  const s = fitted;
  let prev = 0;
  let monotone = true;
  let bounded = true;
  for (let i = 0; i <= 400; i++) {
    const K = F * Math.exp(s.kLo - 0.5 + ((s.kHi - s.kLo + 1) * i) / 400);
    const p = belowProb(s, K);
    if (p < prev - 1e-12) monotone = false;
    if (!(p >= 0 && p <= 1)) bounded = false;
    prev = p;
  }
  ok(monotone, 'CDF non-decreasing from 0.5 below the lowest quoted log-strike to 0.5 above the highest');
  ok(bounded, 'CDF within [0, 1]');

  const put = (K: number) => black76(F, K, s.T, sviIv(s.fit.params, Math.log(K / F), s.T), false);
  const h = F * 1e-3;
  let worst = 0;
  for (const K of [36000, 40000, 45000, 50000, F, 55000, 60000, 65000, 70000]) {
    const digital = (put(K + h) - put(K - h)) / (2 * h);
    worst = Math.max(worst, Math.abs(digital - belowProb(s, K)));
  }
  ok(worst < 1e-3, `equals the finite-difference digital of Black-76 puts on the SVI smile (worst gap ${worst.toExponential(2)})`);

  let worstRoundTrip = 0;
  for (const K of [40000, 48000, F, 56000, 66000]) worstRoundTrip = Math.max(worstRoundTrip, Math.abs(quantile(s, belowProb(s, K)) / K - 1));
  ok(worstRoundTrip < 1e-6, `quantile inverts the CDF (worst ${worstRoundTrip.toExponential(2)})`);

  const flatAtAtm = lognormal(F, sviIv(s.fit.params, 0, s.T), s.T);
  ok(flatAtAtm && belowProb(s, 0.8 * F) > cdf(flatAtAtm, 0.8 * F), 'put skew puts more mass below 0.8F than the lognormal at the ATM vol');
}

const sigma = 0.6;
const T = 30 / 365;
const params = { a: sigma * sigma * T, b: 0, rho: 0, m: 0, sigma: 0.1 };
const flat: Slice = {
  expiry: 'FLAT',
  T,
  days: 30,
  forward: F,
  points: [],
  fit: { params, loss: 0, rmseVolPts: 0 },
  arb: butterflyCheck(params, -1, 1),
  kLo: -1,
  kHi: 1,
  atmIv: sigma * 100,
  rr25: 0,
  bf25: 0,
};
const ln = lognormal(F, sigma, T);
ok(isDensitySlice(flat) && ln, 'a flat smile qualifies and has a lognormal twin');
if (isDensitySlice(flat) && ln) {
  let worst = 0;
  for (let K = 0.4 * F; K <= 2 * F; K += 0.01 * F) worst = Math.max(worst, Math.abs(belowProb(flat, K) - cdf(ln, K)));
  ok(worst < 1e-12, `constant total variance reproduces the lognormal CDF (worst gap ${worst.toExponential(2)})`);
}

console.log(`density.check: ${passes} passed, ${failures} failed`);
if (failures) throw new Error(`${failures} check(s) failed`);
