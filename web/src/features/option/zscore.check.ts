/* Self-check for the history z-score and band maths. Run:
 *   npx esbuild src/features/option/zscore.check.ts --bundle --platform=node --outfile=/tmp/zcheck.js && node /tmp/zcheck.js
 */
import { IV_SD_FLOOR, RELIABLE_SAMPLES, band, statsLevel, windowStats, zLevel, zOf, zText } from './zscore';

let failures = 0;
let passes = 0;
function ok(cond: unknown, msg: string): void {
  if (cond) passes++;
  else {
    failures++;
    console.log(`FAIL  ${msg}`);
  }
}
const near = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) <= tol;

// Sample sd (n - 1), as Postgres STDDEV_SAMP: 2,4,4,4,5,5,7,9 -> mean 5, population sd 2, sample sd sqrt(32/7).
const s = windowStats([2, 4, 4, 4, 5, 5, 7, 9]);
ok(s !== null, 'stats computed');
if (s) {
  ok(s.n === 8, 'n counts samples');
  ok(near(s.mean, 5), 'mean');
  ok(near(s.sd, Math.sqrt(32 / 7)), `sample sd (got ${s.sd})`);
  ok(s.last === 9, 'last is the latest sample');
  ok(near(s.z, 4 / Math.sqrt(32 / 7)), 'z of the last sample');
  ok(near(zOf(5, s), 0), 'z at the mean is 0');
  const [lo1, hi1] = band(s, 1);
  ok(near(hi1 - lo1, 2 * s.sd) && near((hi1 + lo1) / 2, 5), '1σ band symmetric around the mean');
  const [lo2, hi2] = band(s, 2);
  ok(near(zOf(hi2, s), 2) && near(zOf(lo2, s), -2), '2σ band edges are at z = ±2');
}

// Gaps (null) are skipped, as the backend's FILTER (WHERE x IS NOT NULL); "now" is the last non-null.
const g = windowStats([null, 2, 4, null, 4, 4, 5, 5, 7, 9, null]);
ok(g !== null && g.n === 8 && near(g.mean, 5) && g.last === 9, 'nulls skipped, last non-null is now');
ok(windowStats([1, NaN, undefined, 3, Infinity, 5])?.n === 3, 'non-finite values skipped');

// Too few samples or no spread: no z (backend: z NULL when stddev is 0).
ok(windowStats([]) === null, 'empty');
ok(windowStats([1, 2]) === null, 'two samples are too few');
const flat0 = windowStats([3, 3, 3, 3]);
ok(flat0?.status === 'flat' && flat0.sd === 0 && flat0.z === 0, 'flat series: status flat, z 0 (not NaN)');
const noise = windowStats([41.2, 41.2, 41.2 + 1e-12]);
ok(noise?.status === 'flat' && noise.sd === 0, 'float-noise spread treated as flat');
ok(windowStats([1, 2, 3]) !== null, 'three samples are enough to compute');
ok(windowStats([1, 2, 3])?.status === 'few', 'but fewer than RELIABLE_SAMPLES are not graded');
ok(statsLevel(windowStats([1, 2, 3, 4, 5, 6, 7, 8, 9, 30])!).label !== 'few samples', `${RELIABLE_SAMPLES} samples are graded`);
ok(statsLevel(windowStats([5, 5, 5, 9])!).label === 'few samples' && statsLevel(windowStats([5, 5, 5, 9])!).tone === 'muted', 'few samples: muted label, not "extreme"');
ok(zOf(1, { mean: 1, sd: 0 }) === 0, 'zOf with no spread is 0, not NaN');

// The reported case: a 15-minute IV window moving a few hundredths of a vol point. sd ~0.02 pts is under the
// 0.10-pt floor, so it reads "flat" instead of "-2.5σ well below".
const iv15 = [51.82, 51.83, 51.81, 51.82, 51.84, 51.83, 51.82, 51.81, 51.83, 51.82, 51.84, 51.83, 51.82, 51.80, 51.77];
const f = windowStats(iv15, IV_SD_FLOOR);
ok(f !== null && f.sd < IV_SD_FLOOR && f.status === 'flat', `tiny IV spread is flat (sd ${f?.sd.toFixed(3)})`);
ok(f !== null && statsLevel(f).label === 'flat' && Math.abs(f.z) > 2, 'raw z would have read well below; the label says flat');
ok(windowStats(iv15)?.status === 'ok', 'without a floor the same window is graded');
const moving = windowStats([50, 50.4, 50.9, 51.3, 50.8, 51.6, 52.0, 51.5, 51.1, 52.4], IV_SD_FLOOR);
ok(moving?.status === 'ok' && moving.floor === IV_SD_FLOOR, 'IV moving by tenths of a point is graded');

// Negative z when the latest sample is below the mean.
const d = windowStats([10, 11, 12, 11, 10, 7]);
ok(d !== null && d.z < 0, 'below the mean gives a negative z');

// Labels: |z| < 1 in line, [1,2) above/below, [2,3) well, >= 3 extreme.
ok(zLevel(0.99).label === 'in line' && zLevel(-0.99).label === 'in line', 'in line under 1σ');
ok(zLevel(1).label === 'above' && zLevel(-1.5).label === 'below', 'above/below from 1σ');
ok(zLevel(2).label === 'well above' && zLevel(-2.9).label === 'well below', 'well above/below from 2σ');
ok(zLevel(3).label === 'extreme high' && zLevel(-4).label === 'extreme low', 'extreme from 3σ');
ok(zLevel(0.5).tone === 'muted' && zLevel(1.2).tone === 'accent' && zLevel(-2.2).tone === 'warn', 'tones');

// Text: one decimal, explicit sign, true minus.
ok(zText(1.44) === '+1.4σ', `zText positive (${zText(1.44)})`);
ok(zText(-0.26) === '−0.3σ', `zText negative (${zText(-0.26)})`);
ok(zText(0.04) === '0.0σ' && zText(-0.04) === '0.0σ', 'zText rounds to zero without a sign');

console.log(`${passes} passed, ${failures} failed`);
if (failures) throw new Error(`${failures} check(s) failed`);
