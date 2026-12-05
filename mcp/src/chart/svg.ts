// A small dependency-free SVG line chart: one or more stacked panels sharing an x axis, white background, dark text.
// renderChart returns the SVG and a model of exactly what it drew, so a check can compare the picture to the numbers.

export const FONT = 'DejaVu Sans';
const INK = '#111827';
const MUTED = '#4b5563';
const GRID = '#e5e7eb';
const AXIS = '#9ca3af';
export const COLORS = { blue: '#1d4ed8', orange: '#d97706', green: '#15803d', red: '#b91c1c', purple: '#7e22ce', teal: '#0f766e', grey: '#374151' };

export interface Series {
  name: string;
  xs: number[];
  ys: number[];
  color: string;
  dash?: string;
  /** Draw markers instead of a line. */
  dots?: boolean;
  /** Shade between the line and zero: green above, red below. */
  fillZero?: boolean;
}

export interface VLine {
  kind: string;
  x: number;
  label: string;
  color: string;
  dash?: string;
}

export interface Panel {
  yLabel: string;
  yFormat: (v: number) => string;
  series: Series[];
  zeroLine?: boolean;
}

export interface ChartSpec {
  title: string;
  subtitle?: string;
  xLabel: string;
  xFormat: (v: number) => string;
  /** Tick positions; default is a nice linear scale over the domain. */
  xTicks?: number[];
  panels: Panel[];
  vlines?: VLine[];
  width?: number;
  height?: number;
}

export interface ChartModel {
  title: string;
  xDomain: [number, number];
  panels: Array<{ yLabel: string; yDomain: [number, number]; series: Array<{ name: string; xs: number[]; ys: number[]; dots: boolean }> }>;
  vlines: Array<{ kind: string; x: number; label: string }>;
}

export const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
const f = (v: number): string => (Math.round(v * 100) / 100).toString();

/** About n evenly spaced round numbers covering [lo, hi]. */
export function niceTicks(lo: number, hi: number, n = 6): number[] {
  const span = hi - lo;
  if (!(span > 0)) return [lo];
  const raw = span / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return out;
}

function extent(values: number[]): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return lo <= hi ? [lo, hi] : [0, 1];
}

const finitePairs = (s: Series): { xs: number[]; ys: number[] } => {
  const xs: number[] = [];
  const ys: number[] = [];
  s.xs.forEach((x, i) => {
    if (Number.isFinite(x) && Number.isFinite(s.ys[i])) {
      xs.push(x);
      ys.push(s.ys[i]);
    }
  });
  return { xs, ys };
};

export function renderChart(spec: ChartSpec): { svg: string; model: ChartModel } {
  const W = spec.width ?? 960;
  const H = spec.height ?? 540;
  const L = 92;
  const R = 28;
  const T = spec.subtitle ? 86 : 64;
  const plotW = W - L - R;
  const gap = 30;

  const clean = spec.panels.map((p) => p.series.map(finitePairs));
  let [x0, x1] = extent(clean.flat().flatMap((s) => s.xs));
  if (x1 === x0) [x0, x1] = [x0 - 1, x1 + 1];
  const xAt = (x: number): number => L + ((x - x0) / (x1 - x0)) * plotW;

  // Marker labels go under the x axis, packed greedily into rows so neighbours never overprint.
  const markers = (spec.vlines ?? []).filter((v) => v.x >= x0 && v.x <= x1).sort((a, b) => a.x - b.x);
  const rowEnd: number[] = [];
  const placed = markers.map((v) => {
    const w = v.label.length * 7.4;
    const x = xAt(v.x);
    const anchor = x > L + plotW - w / 2 ? 'end' : x < L + w / 2 ? 'start' : 'middle';
    const start = anchor === 'end' ? x - w : anchor === 'start' ? x : x - w / 2;
    let row = rowEnd.findIndex((end) => end + 10 < start);
    if (row < 0) row = rowEnd.length;
    rowEnd[row] = start + w;
    return { v, x, anchor, row };
  });
  const B = 62 + Math.max(1, rowEnd.length) * 16;
  const panelH = (H - T - B - gap * (spec.panels.length - 1)) / spec.panels.length;
  const xTicks = spec.xTicks ?? niceTicks(x0, x1, 7);

  const out: string[] = [];
  const model: ChartModel = { title: spec.title, xDomain: [x0, x1], panels: [], vlines: (spec.vlines ?? []).map(({ kind, x, label }) => ({ kind, x, label })) };
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${FONT}" font-size="13">`);
  out.push(`<rect width="${W}" height="${H}" fill="#ffffff"/>`);
  out.push(`<text x="${L}" y="28" font-size="19" fill="${INK}">${esc(spec.title)}</text>`);
  if (spec.subtitle) out.push(`<text x="${L}" y="50" font-size="13" fill="${MUTED}">${esc(spec.subtitle)}</text>`);

  // Legend on one line under the header, never over the data.
  const named = spec.panels.flatMap((p) => p.series).filter((s) => s.name);
  let lx = L;
  const ly = T - 14;
  for (const s of named) {
    out.push(
      s.dots
        ? `<circle cx="${lx + 9}" cy="${ly - 4}" r="4" fill="${s.color}"/>`
        : `<line x1="${lx}" y1="${ly - 4}" x2="${lx + 20}" y2="${ly - 4}" stroke="${s.color}" stroke-width="3"${s.dash ? ` stroke-dasharray="${s.dash}"` : ''}/>`,
    );
    out.push(`<text x="${lx + 26}" y="${ly}" fill="${INK}">${esc(s.name)}</text>`);
    lx += 26 + s.name.length * 7.4 + 22;
  }

  spec.panels.forEach((panel, pi) => {
    const top = T + pi * (panelH + gap);
    const bottom = top + panelH;
    const data = clean[pi];
    let [y0, y1] = extent(data.flatMap((s) => s.ys).concat(panel.zeroLine ? [0] : []));
    const pad = (y1 - y0 || Math.abs(y0) || 1) * 0.08;
    [y0, y1] = [y0 - pad, y1 + pad];
    const yTicks = niceTicks(y0, y1, Math.max(3, Math.round(panelH / 55)));
    y0 = Math.min(y0, yTicks[0] ?? y0);
    y1 = Math.max(y1, yTicks[yTicks.length - 1] ?? y1);
    const yAt = (y: number): number => bottom - ((y - y0) / (y1 - y0)) * panelH;

    out.push(`<clipPath id="p${pi}"><rect x="${L}" y="${top}" width="${plotW}" height="${panelH}"/></clipPath>`);
    for (const t of yTicks) {
      out.push(`<line x1="${L}" y1="${f(yAt(t))}" x2="${L + plotW}" y2="${f(yAt(t))}" stroke="${GRID}"/>`);
      out.push(`<text x="${L - 8}" y="${f(yAt(t) + 4)}" text-anchor="end" fill="${MUTED}">${esc(panel.yFormat(t))}</text>`);
    }
    for (const t of xTicks) {
      if (t < x0 - 1e-9 || t > x1 + 1e-9) continue;
      out.push(`<line x1="${f(xAt(t))}" y1="${top}" x2="${f(xAt(t))}" y2="${bottom}" stroke="${GRID}"/>`);
      if (pi === spec.panels.length - 1) out.push(`<text x="${f(xAt(t))}" y="${bottom + 20}" text-anchor="middle" fill="${MUTED}">${esc(spec.xFormat(t))}</text>`);
    }
    out.push(`<rect x="${L}" y="${top}" width="${plotW}" height="${panelH}" fill="none" stroke="${AXIS}"/>`);
    if (panel.zeroLine && y0 < 0 && y1 > 0) out.push(`<line x1="${L}" y1="${f(yAt(0))}" x2="${L + plotW}" y2="${f(yAt(0))}" stroke="${INK}" stroke-width="1.2"/>`);
    const mid = top + panelH / 2;
    out.push(`<text transform="translate(18 ${f(mid)}) rotate(-90)" text-anchor="middle" fill="${INK}">${esc(panel.yLabel)}</text>`);

    out.push(`<g clip-path="url(#p${pi})">`);
    panel.series.forEach((s, si) => {
      const { xs, ys } = data[si];
      if (!xs.length) return;
      const pts = xs.map((x, i) => `${f(xAt(x))},${f(yAt(ys[i]))}`);
      if (s.dots) {
        for (const p of pts) {
          const [cx, cy] = p.split(',');
          out.push(`<circle cx="${cx}" cy="${cy}" r="3.2" fill="${s.color}" fill-opacity="0.75"/>`);
        }
        return;
      }
      if (s.fillZero && panel.zeroLine) {
        const z = f(yAt(0));
        const area = `M${f(xAt(xs[0]))},${z} L${pts.join(' L')} L${f(xAt(xs[xs.length - 1]))},${z} Z`;
        out.push(`<clipPath id="up${pi}"><rect x="${L}" y="${top}" width="${plotW}" height="${Math.max(0, yAt(0) - top)}"/></clipPath>`);
        out.push(`<clipPath id="dn${pi}"><rect x="${L}" y="${f(yAt(0))}" width="${plotW}" height="${Math.max(0, bottom - yAt(0))}"/></clipPath>`);
        out.push(`<path d="${area}" fill="${COLORS.green}" fill-opacity="0.16" clip-path="url(#up${pi})"/>`);
        out.push(`<path d="${area}" fill="${COLORS.red}" fill-opacity="0.14" clip-path="url(#dn${pi})"/>`);
      }
      out.push(`<polyline points="${pts.join(' ')}" fill="none" stroke="${s.color}" stroke-width="2.6" stroke-linejoin="round"${s.dash ? ` stroke-dasharray="${s.dash}"` : ''}/>`);
    });
    // Vertical markers span every panel; their labels sit once, above the first.
    for (const v of spec.vlines ?? []) {
      if (v.x < x0 || v.x > x1) continue;
      out.push(`<line x1="${f(xAt(v.x))}" y1="${top}" x2="${f(xAt(v.x))}" y2="${bottom}" stroke="${v.color}" stroke-width="1.6" stroke-dasharray="${v.dash ?? '2 4'}"/>`);
    }
    out.push('</g>');

    model.panels.push({
      yLabel: panel.yLabel,
      yDomain: [y0, y1],
      series: panel.series.map((s, si) => ({ name: s.name, xs: data[si].xs, ys: data[si].ys, dots: !!s.dots })),
    });
  });

  const lastBottom = T + (spec.panels.length - 1) * (panelH + gap) + panelH;
  for (const { v, x, anchor, row } of placed) {
    out.push(`<text x="${f(x)}" y="${lastBottom + 40 + row * 16}" text-anchor="${anchor}" fill="${v.color}">${esc(v.label)}</text>`);
  }
  out.push(`<text x="${L + plotW / 2}" y="${H - 8}" text-anchor="middle" fill="${INK}">${esc(spec.xLabel)}</text>`);
  out.push('</svg>');
  return { svg: out.join('\n'), model };
}
