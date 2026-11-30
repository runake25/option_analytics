/* Self-check for the model reference (Bates at min_days and beyond, the expiry's SVI fit below). Run:
 *   npx esbuild src/lib/reference.check.ts --bundle --platform=node --outfile=/tmp/refcheck.js && node /tmp/refcheck.js
 */
import { expiryRef, inSviBand, noReferenceText, sviRef, sviRefIv, type SliceLike } from './reference';
import { sviIv, sviW, type SviParams } from '../vol/svi';

let failures = 0;
let passes = 0;
function ok(cond: unknown, msg: string): void {
  if (cond) passes++;
  else {
    failures++;
    console.log(`FAIL  ${msg}`);
  }
}
const near = (a: number | null | undefined, b: number, tol = 1e-9) => typeof a === 'number' && Math.abs(a - b) <= tol;

// A 2-day smile: forward 65,000, a gently skewed SVI curve, strikes every 1,000 from 55k to 75k.
const T = 2 / 365;
const F = 65_000;
const P: SviParams = { a: 0.0006, b: 0.012, rho: -0.2, m: 0.005, sigma: 0.06 };
const strikes = Array.from({ length: 21 }, (_, i) => 55_000 + i * 1000);
// Market = SVI plus a small alternating wiggle (noise of 0.3 vol pts), and one strike 3 vol pts rich.
const RICH_K = 66_000;
const mkt = (K: number, i: number) => sviIv(P, Math.log(K / F), T) * 100 + (i % 2 ? 0.3 : -0.3) + (K === RICH_K ? 3 : 0);
const slice: SliceLike = {
  T,
  forward: F,
  points: strikes.map((K, i) => ({ strike: K, k: Math.log(K / F), markIv: mkt(K, i) })),
  fit: { params: P },
  kLo: Math.log(55_000 / F),
  kHi: Math.log(75_000 / F),
};

// ---- IV from SVI params: sqrt(w(k) / T), k = ln(K/F) ----
{
  const s = sviRef(slice)!;
  ok(s !== null, 'sviRef builds');
  const K = 63_000;
  const k = Math.log(K / F);
  ok(near(sviRefIv(s, K), Math.sqrt(sviW(P, k) / T) * 100, 1e-9), 'SVI IV = sqrt(w(k)/T) in percent');
  ok(near(sviRefIv(s, F), Math.sqrt(sviW(P, 0) / T) * 100, 1e-9), 'ATM SVI IV uses k = 0');
  // ---- in-range gating: quoted range, then the |delta| >= 0.05 band ----
  ok(sviRefIv(s, 54_000) === null && sviRefIv(s, 76_000) === null, 'no SVI IV outside the quoted strikes (no extrapolated wings)');
  ok(sviRefIv(s, 55_000) !== null && sviRefIv(s, 75_000) !== null, 'SVI IV at the outermost quoted strikes');
  ok(s.bandLo > s.kLo && s.bandHi < s.kHi, `delta band is inside the quoted range (${s.bandLo.toFixed(3)}..${s.bandHi.toFixed(3)})`);
  ok(inSviBand(s, F) && !inSviBand(s, 55_000) && !inSviBand(s, 75_000), 'ATM inside the band, far wings outside');
  ok(s.n < s.points && s.n >= 5, `band holds a subset of the strikes (${s.n} of ${s.points})`);
  ok(s.arb === null, 'well-behaved SVI has no butterfly arbitrage in the band');
}

// ---- source selection by days ----
{
  const at = (days: number, extra: Partial<Parameters<typeof expiryRef>[0]> = {}) => expiryRef({ expiry: 'X', days, minDays: 7, slice, ...extra });
  ok(at(7).source === 'bates' && at(30).source === 'bates', '>= min_days uses Bates');
  ok(at(6.99).source === 'svi' && at(2).state === 'svi', 'under min_days uses SVI');
  ok(at(0.3).source === 'svi', 'just above 6h still SVI');
  ok(at(0.2).source === 'none' && at(0.2).state === 'expiring', 'under 6h: no reference');
  ok(at(2, { slice: null }).state === 'no-svi' && at(2, { slice: null }).source === 'none', 'short-dated without a fit: no reference');
  ok(at(2, { slice: { ...slice, fit: null } }).source === 'none', 'slice without an SVI fit: no reference');
  ok(at(10, { minDays: 14 }).source === 'svi', 'min_days comes from the model');
  ok(expiryRef({ expiry: 'X', days: 6, slice }).minDays === 7, 'min_days defaults to 7');
  ok(noReferenceText(at(0.2))?.includes('6h') === true, 'notice for the under-6h case');
  ok(noReferenceText(at(2)) === null && noReferenceText(at(30)) === null, 'no notice when there is a reference');
}

// ---- butterfly arbitrage inside the band: curve kept, flagged ----
{
  // b large with rho near -1 and tiny sigma breaks g(k) >= 0 near the minimum.
  const bad: SliceLike = { ...slice, fit: { params: { a: 0.00001, b: 0.2, rho: -0.95, m: 0, sigma: 0.002 } } };
  const er = expiryRef({ expiry: 'X', days: 2, minDays: 7, slice: bad });
  if (er.svi) {
    ok(er.state === 'svi-arb', 'arbitrage in the band: state svi-arb');
    ok(noReferenceText(er)?.includes('butterfly') === true, 'arbitrage notice');
  } else ok(er.state === 'no-svi', 'degenerate fit with no band falls back to none');
}

console.log(`${passes} passed, ${failures} failed`);
if (failures) throw new Error(`${failures} check(s) failed`);
