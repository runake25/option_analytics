/* Self-check for the per-expiry Bates fit quality. Run:
 *   npx esbuild src/features/vol/fitQuality.check.ts --bundle --platform=node --outfile=/tmp/fitcheck.js && node /tmp/fitcheck.js
 */
import { fitByExpiry, modelRuns, notCalibratedText, refStatus } from './fitQuality';

let failures = 0;
let passes = 0;
function ok(cond: unknown, msg: string): void {
  if (cond) passes++;
  else {
    failures++;
    console.log(`FAIL  ${msg}`);
  }
}
const near = (a: number | null, b: number, tol = 1e-9) => a !== null && Math.abs(a - b) <= tol;

const now = Date.UTC(2026, 10, 18, 7, 0); // 18 Nov 2026 07:00 UTC, an hour before the 18NOV26 expiry
const inst = (r: number, inRange: boolean, delta: number) => ({ model_iv: 50, iv_residual: r, in_range: inRange, model_delta: delta });
const model = {
  rmse_vol_pts: 0.4,
  min_days: 7,
  instruments: {
    // 18NOV26: nothing in range -> not calibrated (< 7 days)
    'BTC-18NOV26-60000-P': inst(-30, false, -0.02),
    'BTC-18NOV26-60000-C': inst(5, false, 0.98), // ITM twin: ignored in favour of the OTM put
    'BTC-18NOV26-70000-C': inst(40, false, 0.01),
    // 27NOV26: in range fits, wings do not -> partly fitted
    'BTC-27NOV26-50000-P': inst(9, false, -0.01),
    'BTC-27NOV26-64000-P': inst(0.3, true, -0.3),
    'BTC-27NOV26-66000-C': inst(-0.4, true, 0.45),
    'BTC-27NOV26-66000-P': inst(7, true, -0.55), // ITM twin ignored
    'BTC-27NOV26-80000-C': inst(-6, false, 0.02),
    // 26MAR27: everything close -> fitted
    'BTC-26MAR27-60000-P': inst(0.2, true, -0.3),
    'BTC-26MAR27-70000-C': inst(-0.1, true, 0.4),
    'BTC-26MAR27-90000-C': inst(0.5, false, 0.04),
    // 25DEC26: calibrated strikes miss badly -> poor
    'BTC-25DEC26-60000-P': inst(2, true, -0.3),
    'BTC-25DEC26-70000-C': inst(-2, true, 0.4),
    // junk entries are skipped
    'BTC-25DEC26-xx-C': inst(1, true, 0.4),
    'BTC-29JAN27-70000-C': { model_iv: 50, in_range: true },
  },
};
const fits = fitByExpiry(model, now, 1); // modelFlagVolPts(0.4) = max(1, 0.8)
const by = Object.fromEntries(fits.map((f) => [f.expiry, f]));
ok(fits.map((f) => f.expiry).join() === '18NOV26,27NOV26,25DEC26,26MAR27', `sorted by days (${fits.map((f) => f.expiry).join()})`);
ok(near(by['18NOV26'].days, 1 / 24, 1e-6), 'days to the 08:00 UTC settlement');
ok(by['18NOV26'].status === 'short' && by['18NOV26'].inFit === 0 && by['18NOV26'].strikes === 2, '18NOV not calibrated, one OTM instrument per strike');
ok(by['18NOV26'].rmseIn === null && near(by['18NOV26'].rmseAll, Math.sqrt((900 + 1600) / 2)), '18NOV rmse all from the OTM put, not the ITM call');
const n = by['27NOV26'];
ok(n.strikes === 4 && n.inFit === 2, `27NOV 2 of 4 strikes in fit (${n.inFit}/${n.strikes})`);
ok(near(n.rmseIn, Math.sqrt((0.09 + 0.16) / 2)), '27NOV rmse in fit uses the OTM call at 66000');
ok(near(n.rmseAll, Math.sqrt((81 + 0.09 + 0.16 + 36) / 4)), '27NOV rmse all');
ok(n.status === 'partial' && n.fitLo === 64000 && n.fitHi === 66000, '27NOV partly fitted, fit range 64000-66000');
ok(by['26MAR27'].status === 'fitted', '26MAR fitted');
ok(by['25DEC26'].status === 'poor' && by['25DEC26'].strikes === 2, '25DEC poor (2 vol pts > 1 point threshold), junk skipped');
ok(!('29JAN27' in by), 'instrument without a residual is skipped');
ok(notCalibratedText(by['18NOV26'], 7) === 'Bates not calibrated for expiries under 7 days', 'short-expiry notice');
ok(notCalibratedText(n, 7) === null, 'no notice when some strikes are calibrated');
ok(notCalibratedText({ inFit: 0, status: 'none' }, 7)?.startsWith('No strike') === true, 'notice for an expiry with no strike in range');

// modelRuns: solid runs stay within calibrated points; dashed runs carry the joints.
const P = (x: number, inFit: boolean) => ({ x, iv: x, inFit });
const runs = modelRuns([P(1, false), P(2, true), P(3, true), P(4, false), P(5, false), P(6, true)]);
ok(runs.map((r) => `${r.inFit ? 'S' : 'D'}${r.pts.map((p) => p.x).join('')}`).join(' ') === 'D12 S23 D3456 S6', `runs (${runs.map((r) => `${r.inFit ? 'S' : 'D'}${r.pts.map((p) => p.x).join('')}`).join(' ')})`);
ok(modelRuns([]).length === 0 && modelRuns([P(1, true), P(2, true)]).length === 1, 'trivial runs');

// ---- reference-aware status and notices (short expiries use the SVI reference) ----
ok(refStatus('short', { state: 'svi' }) === 'svi', 'short expiry with an SVI reference shows "SVI reference"');
ok(refStatus('fitted', { state: 'bates' }) === 'fitted' && refStatus('poor', undefined) === 'poor', 'Bates expiries keep their Bates status');
ok(refStatus(undefined, { state: 'expiring' }) === 'expiring', 'under 6h: no reference status');
ok(refStatus(undefined, undefined) === null, 'nothing known: no status');
ok(notCalibratedText(by['18NOV26'], 7, { state: 'svi' })?.startsWith('SVI reference (<7d)') === true, 'SVI notice replaces the Bates one');
ok(notCalibratedText(by['18NOV26'], 7, { state: 'expiring' }) === 'No model reference (under 6h to expiry)', 'under-6h notice');
ok(notCalibratedText(n, 7, { state: 'bates' }) === null, 'Bates expiry with calibrated strikes: no notice');

console.log(`${passes} passed, ${failures} failed`);
if (failures) throw new Error(`${failures} check(s) failed`);
