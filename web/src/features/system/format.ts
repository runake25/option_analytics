/*
 * Number formatting and trend helpers for the System page. Pure (no imports that read import.meta.env), so the health
 * logic and its check script can use them under plain node.
 */
import type { Metrics, Sample } from './metrics';

/** How often the page reads /api/metrics. Metrics change slowly now that ingest is batched; 5 s keeps this page cheap. */
export const REFRESH_MS = 5000;

const n0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const n1 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
export const num0 = (v: number) => n0.format(v);
export const num1 = (v: number) => n1.format(v);

export function micros(v: number): string {
  if (!v) return '—';
  if (v >= 1_000_000) return `${n1.format(v / 1_000_000)} s`;
  if (v >= 1000) return `${n1.format(v / 1000)} ms`;
  return `${n0.format(v)} µs`;
}

export function bytes(v: number): string {
  if (v >= 1 << 30) return `${n1.format(v / (1 << 30))} GB`;
  if (v >= 1 << 20) return `${n1.format(v / (1 << 20))} MB`;
  if (v >= 1 << 10) return `${n1.format(v / (1 << 10))} KB`;
  return `${n0.format(v)} B`;
}

export function duration(s: number): string {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

/** One trend reading: when it was taken (ms since epoch) and its value. */
export interface Point {
  at: number;
  v: number;
}

/**
 * A per-second rate from a cumulative counter, between consecutive readings (server uptime as the clock), stamped
 * with the later reading. Negative steps (a counter reset) are skipped.
 */
export function rateSeries(h: Sample[], counter: (m: Metrics) => number | undefined): Point[] {
  const out: Point[] = [];
  for (let i = 1; i < h.length; i++) {
    const a = counter(h[i - 1].m);
    const b = counter(h[i].m);
    const dt = h[i].m.uptime_seconds - h[i - 1].m.uptime_seconds;
    if (a === undefined || b === undefined || !(dt > 0) || b < a) continue;
    out.push({ at: h[i].at, v: (b - a) / dt });
  }
  return out;
}

/** A gauge's recent values (missing readings skipped). */
export function series(h: Sample[], gauge: (m: Metrics) => number | undefined): Point[] {
  const out: Point[] = [];
  for (const s of h) {
    const v = gauge(s.m);
    if (typeof v === 'number' && Number.isFinite(v)) out.push({ at: s.at, v });
  }
  return out;
}
