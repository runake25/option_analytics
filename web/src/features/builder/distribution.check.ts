/* Self-check for the implied-distribution maths. Run:
 *   npx esbuild src/features/builder/distribution.check.ts --bundle --platform=node --outfile=/tmp/distcheck.js && node /tmp/distcheck.js
 */
import { cdf, forwardAt, horizonDays, lognormal, pdf, priceAtSigmas } from './distribution';

let failed = 0;
function assert(name: string, cond: boolean, detail = ''): void {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!cond) failed++;
}

const F = 90_000;
for (const [sigma, T] of [[0.55, 30 / 365], [0.8, 7 / 365], [0.4, 1]] as const) {
  const d = lognormal(F, sigma, T);
  if (!d) throw new Error('distribution expected');
  const tag = `F=${F} sigma=${sigma} T=${T.toFixed(3)}`;

  // Trapezoid integral of the density over a very wide range.
  let area = 0;
  let mean = 0;
  const lo = F * 0.001;
  const hi = F * 20;
  const n = 400_000;
  const h = (hi - lo) / n;
  for (let i = 0; i <= n; i++) {
    const S = lo + i * h;
    const w = i === 0 || i === n ? 0.5 : 1;
    area += w * pdf(d, S) * h;
    mean += w * S * pdf(d, S) * h;
  }
  assert(`${tag}: density integrates to 1`, Math.abs(area - 1) < 1e-4, `area=${area.toFixed(6)}`);
  assert(`${tag}: mean equals the forward`, Math.abs(mean / F - 1) < 1e-3, `mean=${mean.toFixed(1)}`);

  const median = F * Math.exp((-sigma * sigma * T) / 2);
  assert(`${tag}: CDF at median is 0.5`, Math.abs(cdf(d, median) - 0.5) < 1e-6, `cdf=${cdf(d, median).toFixed(8)}`);
  assert(`${tag}: priceAtSigmas(0) is the median`, Math.abs(priceAtSigmas(d, 0) / median - 1) < 1e-12);

  const within1 = cdf(d, priceAtSigmas(d, 1)) - cdf(d, priceAtSigmas(d, -1));
  assert(`${tag}: P(within +-1 sigma, log space) = 0.6827`, Math.abs(within1 - 0.6827) < 5e-4, `p=${within1.toFixed(5)}`);
  const within2 = cdf(d, priceAtSigmas(d, 2)) - cdf(d, priceAtSigmas(d, -2));
  assert(`${tag}: P(within +-2 sigma) = 0.9545`, Math.abs(within2 - 0.9545) < 5e-4, `p=${within2.toFixed(5)}`);
  assert(`${tag}: CDF is monotone and bounded`, cdf(d, 1) < 1e-9 && cdf(d, 1e9) > 1 - 1e-9 && cdf(d, F * 0.9) < cdf(d, F));
}

assert('rejects zero time / vol / forward', lognormal(F, 0.5, 0) === null && lognormal(F, 0, 1) === null && lognormal(0, 0.5, 1) === null);
assert('forwardAt: expiry end and spot start', forwardAt(100, 102, 0.1, 0.1) === 102 && Math.abs(forwardAt(100, 102, 0, 0.1) - 100) < 1e-9);
assert('forwardAt: halfway is the geometric mean', Math.abs(forwardAt(100, 121, 0.05, 0.1) - 110) < 1e-9);
const a = horizonDays(30, 0);
const b = horizonDays(30, 10);
const c = horizonDays(30, 30);
assert('horizonDays: Today falls back to expiry', a.atExpiry && a.days === 30);
assert('horizonDays: mid date uses the date', !b.atExpiry && b.days === 10);
assert('horizonDays: slider at expiry is expiry', c.atExpiry && c.days === 30);

if (failed) throw new Error(`${failed} check(s) failed`);
console.log('\nall checks passed');
