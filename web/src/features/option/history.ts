/** History API access and chart scales, shared by the contract page's charts. */
import { API_URL } from '../../lib/api';

export interface ApiPoint {
  time: string;
  mark_price: number;
  mark_iv: number;
  underlying_price?: number;
}

/** A plotted sample. All-null points mark a gap in the data and break the line. */
export interface Point {
  t: number;
  /** Mark price in USD (the API already multiplies the coin price by the underlying). */
  mark: number | null;
  /** Mark IV in percent. */
  iv: number | null;
  /** Underlying price in USD. */
  und: number | null;
}

export type Range = '15m' | '1h' | '4h' | '24h' | '7d';
export const RANGES: Range[] = ['15m', '1h', '4h', '24h', '7d'];
export const RANGE_MINUTES: Record<Range, number> = { '15m': 15, '1h': 60, '4h': 240, '24h': 1440, '7d': 10080 };
/** Ranges beyond 4 hours come from the hourly table. */
export const COARSE: Record<Range, boolean> = { '15m': false, '1h': false, '4h': false, '24h': true, '7d': true };

export type Series = 'price' | 'iv' | 'und';

const pos = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

/** Rows to points; where samples are more than 2.5x the median spacing apart, a gap point is inserted. */
export function toPoints(rows: ApiPoint[]): Point[] {
  const pts: Point[] = [];
  for (const r of rows) {
    const t = Date.parse(r.time);
    if (!Number.isFinite(t)) continue;
    pts.push({ t, mark: pos(r.mark_price), iv: pos(r.mark_iv), und: pos(r.underlying_price) });
  }
  pts.sort((a, b) => a.t - b.t);
  if (pts.length < 3) return pts;
  const gaps = pts
    .slice(1)
    .map((p, i) => p.t - pts[i].t)
    .sort((a, b) => a - b);
  const limit = gaps[Math.floor(gaps.length / 2)] * 2.5;
  const out: Point[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    if (pts[i].t - pts[i - 1].t > limit) out.push({ t: pts[i - 1].t + 1, mark: null, iv: null, und: null });
    out.push(pts[i]);
  }
  return out;
}

export async function fetchRange(name: string, range: Range, now: number, signal: AbortSignal): Promise<Point[]> {
  const start = new Date(now - RANGE_MINUTES[range] * 60_000).toISOString();
  const url = `${API_URL}/api/history/${encodeURIComponent(name)}?start_time=${start}&end_time=${new Date(now).toISOString()}&timeframe=${range}`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.json();
  return toPoints(Array.isArray(body?.data) ? body.data : []);
}

export const valueOf = (p: Point, s: Series): number | null => (s === 'price' ? p.mark : s === 'iv' ? p.iv : p.und);

/** Min and max of a series, widened to at least `minSpan` so tick labels stay distinct. */
export function domainOf(vals: Array<number | null>, minSpan: number): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of vals) if (v !== null) {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  if (lo > hi) return [0, 1];
  const pad = Math.max((hi - lo) * 0.08, 0);
  lo -= pad;
  hi += pad;
  if (hi - lo < minSpan) {
    const mid = (lo + hi) / 2;
    return [mid - minSpan / 2, mid + minSpan / 2];
  }
  return [lo, hi];
}

export function timeTick(t: number, range: Range): string {
  const d = new Date(t);
  return range === '24h' || range === '7d'
    ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + (range === '24h' ? ` ${String(d.getHours()).padStart(2, '0')}h` : '')
    : d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
}

const TICK_STEPS_MIN = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880];

/** Round local-clock tick times (on the 10 minutes, the hour, midnight...) inside [t0, t1], at most `max` of them. */
export function timeTicks(t0: number, t1: number, max: number): number[] {
  const span = (t1 - t0) / 60_000;
  const step = (TICK_STEPS_MIN.find((m) => span / m <= max) ?? 2880) * 60_000;
  const off = -new Date(t0).getTimezoneOffset() * 60_000; // local wall-clock offset, so the ticks fall on local hours
  const out: number[] = [];
  for (let t = Math.ceil((t0 + off) / step) * step - off; t <= t1; t += step) out.push(t);
  return out;
}
