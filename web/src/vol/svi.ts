// Raw SVI (Gatheral) slice fitting. Pure TypeScript, no React, no dependencies.
//
//   w(k) = a + b * ( rho * (k - m) + sqrt((k - m)^2 + sigma^2) ),   w = IV^2 * T
//
// Fit method (Zeliade "quasi-explicit" reduction): for fixed (m, sigma) put
// y = (k - m)/sigma, so w = a + d*y + c*sqrt(y^2 + 1) with d = rho*b*sigma and
// c = b*sigma. That is LINEAR in (a, d, c), so a weighted least squares solve plus
// a few boundary candidates handles the constraints exactly; only (m, ln sigma) is
// searched numerically: a coarse deterministic grid, then Nelder-Mead restarts from
// the best grid cells. Fully deterministic (no random seeds).

export interface SviParams {
  a: number;
  b: number;
  rho: number;
  m: number;
  sigma: number;
}

export interface SviFit {
  params: SviParams;
  /** Weighted objective at the optimum (see fitSvi). */
  loss: number;
  /** Unweighted RMSE of IV in vol points (IV x 100), measured on the input points. */
  rmseVolPts: number;
}

export interface SviInput {
  /** Log-moneyness ln(K/F). */
  k: number[];
  /** Market total variance IV^2 * T. */
  w: number[];
  /** Non-negative weights, typically vega. Normalised internally. */
  weight: number[];
  /** Years to expiry, used only to report RMSE in IV terms. */
  T: number;
}

const RHO_MAX = 0.999;
const SIGMA_MIN = 0.005;
const SIGMA_MAX = 3;

export function sviW(p: SviParams, k: number): number {
  const x = k - p.m;
  return p.a + p.b * (p.rho * x + Math.sqrt(x * x + p.sigma * p.sigma));
}

/** IV (decimal) of the slice at log-moneyness k. */
export function sviIv(p: SviParams, k: number, T: number): number {
  return Math.sqrt(Math.max(sviW(p, k), 0) / T);
}

/** First and second derivative of w in k. */
export function sviDerivs(p: SviParams, k: number): { w1: number; w2: number } {
  const x = k - p.m;
  const s = Math.sqrt(x * x + p.sigma * p.sigma);
  return { w1: p.b * (p.rho + x / s), w2: (p.b * p.sigma * p.sigma) / (s * s * s) };
}

/** Whether a + b*sigma*sqrt(1-rho^2) >= 0 (w non-negative everywhere), b >= 0, |rho| < 1, sigma > 0. */
export function sviValid(p: SviParams): boolean {
  return (
    p.b >= 0 &&
    Math.abs(p.rho) < 1 &&
    p.sigma > 0 &&
    p.a + p.b * p.sigma * Math.sqrt(1 - p.rho * p.rho) >= -1e-12
  );
}

// ---- inner linear problem -------------------------------------------------

/** Solve the n x n system A x = r by Gaussian elimination with partial pivoting. */
function solve(A: number[][], r: number[]): number[] | null {
  const n = r.length;
  const M = A.map((row, i) => [...row, r[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let i = c + 1; i < n; i++) if (Math.abs(M[i][c]) > Math.abs(M[p][c])) p = i;
    if (Math.abs(M[p][c]) < 1e-14) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let i = c + 1; i < n; i++) {
      const f = M[i][c] / M[c][c];
      for (let j = c; j <= n; j++) M[i][j] -= f * M[c][j];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = M[i][n];
    for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j];
    x[i] = s / M[i][i];
  }
  return x;
}

/** Weighted LS of w on the given basis columns. */
function lsq(cols: number[][], w: number[], wt: number[]): number[] | null {
  const p = cols.length;
  const n = w.length;
  const A: number[][] = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const r = new Array<number>(p).fill(0);
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < p; a++) {
      r[a] += wt[i] * cols[a][i] * w[i];
      for (let b = a; b < p; b++) A[a][b] += wt[i] * cols[a][i] * cols[b][i];
    }
  }
  for (let a = 0; a < p; a++) {
    A[a][a] += 1e-12;
    for (let b = 0; b < a; b++) A[a][b] = A[b][a];
  }
  return solve(A, r);
}

function loss(p: SviParams, k: number[], w: number[], wt: number[]): number {
  let s = 0;
  for (let i = 0; i < k.length; i++) {
    const e = sviW(p, k[i]) - w[i];
    s += wt[i] * e * e;
  }
  return s;
}

/** Best constrained (a, b, rho) for fixed (m, sigma), picked among feasible candidates. */
function inner(k: number[], w: number[], wt: number[], m: number, sigma: number): { p: SviParams; loss: number } | null {
  const n = k.length;
  const y = k.map((x) => (x - m) / sigma);
  const z = y.map((v) => Math.sqrt(v * v + 1));
  const one = new Array<number>(n).fill(1);
  const cands: Array<{ a: number; d: number; c: number }> = [];

  const u = lsq([one, y, z], w, wt);
  if (u && u[2] >= 0 && Math.abs(u[1]) < RHO_MAX * u[2]) cands.push({ a: u[0], d: u[1], c: u[2] });
  for (const r of [RHO_MAX, -RHO_MAX]) {
    const e = lsq([one, y.map((v, i) => r * v + z[i])], w, wt);
    if (e && e[1] >= 0) cands.push({ a: e[0], d: r * e[1], c: e[1] });
  }
  const mean = lsq([one], w, wt);
  if (mean) cands.push({ a: mean[0], d: 0, c: 0 });

  let best: { p: SviParams; loss: number } | null = null;
  for (const cd of cands) {
    // a + sqrt(c^2 - d^2) >= 0  <=>  a >= -b*sigma*sqrt(1-rho^2)
    const aMin = -Math.sqrt(Math.max(cd.c * cd.c - cd.d * cd.d, 0));
    const a = Math.max(cd.a, aMin);
    const rho = cd.c > 1e-12 ? cd.d / cd.c : 0;
    const p: SviParams = { a, b: cd.c / sigma, rho, m, sigma };
    const l = loss(p, k, w, wt);
    if (!best || l < best.loss) best = { p, loss: l };
  }
  return best;
}

// ---- outer 2-D search -----------------------------------------------------

/** Deterministic Nelder-Mead minimiser. */
export function nelderMead(
  f: (x: number[]) => number,
  x0: number[],
  step: number[],
  maxIter = 200,
  tol = 1e-9,
): { x: number[]; fx: number } {
  const n = x0.length;
  let pts = [x0.slice()];
  for (let i = 0; i < n; i++) {
    const p = x0.slice();
    p[i] += step[i];
    pts.push(p);
  }
  let fs = pts.map(f);
  for (let it = 0; it < maxIter; it++) {
    const idx = fs.map((_, i) => i).sort((i, j) => fs[i] - fs[j]);
    pts = idx.map((i) => pts[i]);
    fs = idx.map((i) => fs[i]);
    if (Math.abs(fs[n] - fs[0]) <= tol * (Math.abs(fs[0]) + tol)) break;
    const c = new Array<number>(n).fill(0);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) c[j] += pts[i][j] / n;
    const at = (t: number) => c.map((cj, j) => cj + t * (pts[n][j] - cj));
    const xr = at(-1);
    const fr = f(xr);
    if (fr < fs[0]) {
      const xe = at(-2);
      const fe = f(xe);
      if (fe < fr) { pts[n] = xe; fs[n] = fe; } else { pts[n] = xr; fs[n] = fr; }
    } else if (fr < fs[n - 1]) {
      pts[n] = xr; fs[n] = fr;
    } else {
      const xc = fr < fs[n] ? at(-0.5) : at(0.5);
      const fc = f(xc);
      if (fc < Math.min(fr, fs[n])) { pts[n] = xc; fs[n] = fc; }
      else {
        for (let i = 1; i <= n; i++) {
          pts[i] = pts[0].map((v, j) => v + 0.5 * (pts[i][j] - v));
          fs[i] = f(pts[i]);
        }
      }
    }
  }
  let bi = 0;
  for (let i = 1; i <= n; i++) if (fs[i] < fs[bi]) bi = i;
  return { x: pts[bi], fx: fs[bi] };
}

/**
 * Fit raw SVI to total variances. The objective is sum_i wt_i (w_model - w_i)^2 with
 * wt_i = vegaNorm_i / w_i, which equals vega-weighted squared IV error to first order
 * (dIV = dw / (2 sqrt(w T)), so dIV^2 ~ dw^2 / (4 w T)).
 * Returns null when there are fewer than 5 usable points.
 */
export function fitSvi(input: SviInput): SviFit | null {
  const { k, w, T } = input;
  const idx: number[] = [];
  for (let i = 0; i < k.length; i++) {
    if (Number.isFinite(k[i]) && Number.isFinite(w[i]) && w[i] > 0 && input.weight[i] > 0) idx.push(i);
  }
  if (idx.length < 5) return null;
  const ks = idx.map((i) => k[i]);
  const ws = idx.map((i) => w[i]);
  const maxV = Math.max(...idx.map((i) => input.weight[i]));
  // Floor keeps far wings from being ignored entirely.
  const wt = idx.map((i, j) => Math.max(input.weight[i] / maxV, 0.02) / ws[j]);

  const kMin = Math.min(...ks);
  const kMax = Math.max(...ks);
  const pad = 0.25 * (kMax - kMin) + 0.05;
  const mLo = kMin - pad;
  const mHi = kMax + pad;
  const clampM = (m: number) => Math.min(Math.max(m, mLo), mHi);
  const clampS = (ls: number) => Math.min(Math.max(Math.exp(ls), SIGMA_MIN), SIGMA_MAX);

  const obj = (x: number[]): number => {
    const r = inner(ks, ws, wt, clampM(x[0]), clampS(x[1]));
    // Soft wall so NM does not wander off the box.
    const out = (x[0] - clampM(x[0])) ** 2 + (x[1] - Math.log(clampS(x[1]))) ** 2;
    return (r ? r.loss : 1e6) * (1 + 1e3 * out) + 1e3 * out * 1e-6;
  };

  // Coarse deterministic grid of seeds.
  const seeds: Array<{ x: number[]; f: number }> = [];
  const nm = 9;
  for (let i = 0; i < nm; i++) {
    const m = mLo + ((mHi - mLo) * i) / (nm - 1);
    for (const s of [0.03, 0.1, 0.3, 0.8]) {
      const x = [m, Math.log(s)];
      seeds.push({ x, f: obj(x) });
    }
  }
  seeds.sort((p, q) => p.f - q.f);

  let bestX = seeds[0].x;
  let bestF = seeds[0].f;
  const used: number[][] = [];
  for (const sd of seeds) {
    if (used.length >= 3) break;
    if (used.some((u) => Math.abs(u[0] - sd.x[0]) < 1e-9 && Math.abs(u[1] - sd.x[1]) < 1e-9)) continue;
    used.push(sd.x);
    const r = nelderMead(obj, sd.x, [0.05 * (mHi - mLo) + 0.01, 0.4], 250);
    if (r.fx < bestF) { bestF = r.fx; bestX = r.x; }
  }

  const fin = inner(ks, ws, wt, clampM(bestX[0]), clampS(bestX[1]));
  if (!fin || !sviValid(fin.p)) return null;
  let se = 0;
  for (let i = 0; i < ks.length; i++) {
    const e = sviIv(fin.p, ks[i], T) - Math.sqrt(ws[i] / T);
    se += e * e;
  }
  return { params: fin.p, loss: fin.loss, rmseVolPts: Math.sqrt(se / ks.length) * 100 };
}

// ---- butterfly arbitrage --------------------------------------------------

export interface ButterflyCheck {
  ok: boolean;
  /** Minimum of g(k) over the grid. */
  minG: number;
  /** Contiguous k intervals where g(k) < 0. */
  violations: Array<[number, number]>;
}

/** Gatheral's g(k) = (1 - k w'/(2w))^2 - (w'^2/4)(1/w + 1/4) + w''/2; density >= 0 iff g >= 0. */
export function sviG(p: SviParams, k: number): number {
  const w = sviW(p, k);
  if (w <= 0) return -Infinity;
  const { w1, w2 } = sviDerivs(p, k);
  const t = 1 - (k * w1) / (2 * w);
  return t * t - (w1 * w1 * (1 / w + 0.25)) / 4 + w2 / 2;
}

export function butterflyCheck(p: SviParams, kLo: number, kHi: number, n = 241): ButterflyCheck {
  const eps = -1e-9;
  let minG = Infinity;
  const violations: Array<[number, number]> = [];
  let start: number | null = null;
  let prev = kLo;
  for (let i = 0; i < n; i++) {
    const k = kLo + ((kHi - kLo) * i) / (n - 1);
    const g = sviG(p, k);
    if (g < minG) minG = g;
    if (g < eps) {
      if (start === null) start = k;
    } else if (start !== null) {
      violations.push([start, prev]);
      start = null;
    }
    prev = k;
  }
  if (start !== null) violations.push([start, prev]);
  return { ok: violations.length === 0, minG, violations };
}
