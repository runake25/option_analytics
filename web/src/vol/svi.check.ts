// Self-check: run with `npx tsx src/vol/svi.check.ts`. Throws (non-zero exit) on failure.
import { butterflyCheck, fitSvi, sviIv, sviW, type SviParams } from './svi';

let failed = 0;
function assert(name: string, cond: boolean, detail = ''): void {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!cond) failed++;
}

const truth: SviParams = { a: 0.02, b: 0.15, rho: -0.4, m: 0.03, sigma: 0.2 };
const T = 0.25;
const ks = Array.from({ length: 25 }, (_, i) => -0.6 + i * 0.05);
const vega = ks.map((k) => Math.exp(-(k * k) / 0.15));

function run(label: string, noiseVp: number, tolVp: number): void {
  // Deterministic pseudo-noise, alternating sign.
  const iv = ks.map((k, i) => sviIv(truth, k, T) + ((i % 2 ? 1 : -1) * noiseVp) / 100);
  const fit = fitSvi({ k: ks, w: iv.map((v) => v * v * T), weight: vega, T });
  if (!fit) { assert(`${label}: fit returned`, false); return; }
  let maxErr = 0;
  for (let k = -0.5; k <= 0.5; k += 0.05) maxErr = Math.max(maxErr, Math.abs(sviIv(fit.params, k, T) - sviIv(truth, k, T)) * 100);
  console.log(`      ${label}: params`, JSON.stringify(fit.params, (_, v) => (typeof v === 'number' ? +v.toFixed(4) : v)), `rmse=${fit.rmseVolPts.toFixed(4)}vp maxCurveErr=${maxErr.toFixed(4)}vp`);
  assert(`${label}: curve within ${tolVp}vp of truth on k in [-0.5,0.5]`, maxErr < tolVp);
  assert(`${label}: constraints hold`, fit.params.b >= 0 && Math.abs(fit.params.rho) < 1 && fit.params.sigma > 0 &&
    fit.params.a + fit.params.b * fit.params.sigma * Math.sqrt(1 - fit.params.rho ** 2) >= -1e-9);
}

run('noiseless', 0, 0.02);
run('noisy +-0.15vp', 0.15, 0.3);

assert('truth slice has no butterfly arbitrage', butterflyCheck(truth, -0.6, 0.6).ok);
// Gatheral's well-known arbitrageable slice (Gatheral & Jacquier 2014, fig 3.1).
const bad: SviParams = { a: -0.041, b: 0.1331, rho: 0.306, m: 0.3586, sigma: 0.4153 };
const chk = butterflyCheck(bad, -1.5, 1.5);
console.log('      Gatheral example: minG=', chk.minG.toFixed(4), 'violations=', JSON.stringify(chk.violations.map((v) => v.map((x) => +x.toFixed(2)))));
assert('Gatheral-Jacquier example flagged as arbitrage', !chk.ok && chk.minG < 0);
assert('sviW sanity', Math.abs(sviW(truth, truth.m) - (truth.a + truth.b * truth.sigma)) < 1e-12);

if (failed) throw new Error(`${failed} check(s) failed`);
console.log('all checks passed');
