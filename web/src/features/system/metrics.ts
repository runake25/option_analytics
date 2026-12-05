import { useCallback, useEffect, useState } from 'react';
import { API_URL } from '../../lib/api';
import { REFRESH_MS } from './format';

export interface Percentiles {
  p50_us: number;
  p95_us: number;
  p99_us: number;
  count: number;
}

export interface Metrics {
  go_runtime: {
    num_goroutine: number;
    gc_pause_ms: number;
    num_gc: number;
    heap_alloc: number;
    heap_inuse: number;
    alloc_rate_mb_sec: number;
    heap_idle?: number;
    heap_released?: number;
    stack_inuse?: number;
    /** Share of the process's CPU time spent in garbage collection since start (0..1). */
    gc_cpu_fraction?: number;
  };
  latency: Percentiles & { throughput_per_sec: number; p999_us?: number; mean_us?: number; max_us?: number };
  data_freshness: Percentiles & { mean_us?: number };
  persistence_worker?: { snapshots_written?: number; errors_count?: number };
  pipeline?: {
    clients: number;
    ws_resyncs?: number;
    feed: {
      connected: boolean;
      channels: number;
      messages: number;
      reconnects: number;
      tracked: number;
      priced: number;
      data_age_seconds: number;
      /** Deribit WebSocket connections the options are spread across; absent on servers that predate the per-instrument stream. */
      shards?: number;
    };
    publisher: {
      interval_ms: number;
      batches: number;
      last_seq?: number;
      options_sent: number;
      bytes_published: number;
      redis_fallbacks: number;
      redis_configured: boolean;
      last_redis_error?: string;
    };
  };
  uptime_seconds: number;
}

/** One reading, stamped with the client time it arrived. */
export interface Sample {
  at: number;
  m: Metrics;
}

/** About 10 minutes of readings at the 5 s poll. */
const HISTORY = 120;
/**
 * Readings kept for the sparklines. Module-level so a quick trip to another page keeps the trend;
 * a pause longer than a few polls (tab hidden, page left) starts a fresh series rather than drawing
 * a straight line across the gap.
 */
let history: Sample[] = [];
function remember(m: Metrics, at: number): Sample[] {
  const last = history[history.length - 1];
  const restarted = last && m.uptime_seconds < last.m.uptime_seconds;
  history = !last || restarted || at - last.at > REFRESH_MS * 4 ? [{ at, m }] : [...history, { at, m }].slice(-HISTORY);
  return history;
}

export interface MetricsState {
  metrics: Metrics | null;
  /** Recent readings, oldest first (the last one is `metrics`). */
  history: Sample[];
  error: string | null;
  fetchedAt: number | null;
  loading: boolean;
  reload: () => void;
}

/** Polls /api/metrics while the tab is visible. Keeps the last good reading when a refresh fails. */
export function useMetrics(): MetricsState {
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [hist, setHist] = useState<Sample[]>(history);
  const [error, setError] = useState<string | null>(null);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let alive = true;
    const ctl = new AbortController();
    const load = async () => {
      try {
        const res = await fetch(`${API_URL}/api/metrics`, { signal: ctl.signal });
        if (!res.ok) throw new Error(`The server answered HTTP ${res.status}.`);
        const data = (await res.json()) as Metrics;
        if (!alive) return;
        const at = Date.now();
        setMetrics(data);
        setHist(remember(data, at));
        setError(null);
        setFetchedAt(at);
      } catch (e) {
        if (alive && (e as Error).name !== 'AbortError') setError((e as Error).message || 'The request failed.');
      } finally {
        if (alive) setLoading(false);
      }
    };
    void load();
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, REFRESH_MS);
    // Polling pauses while the tab is hidden; read at once on return so the health summary never judges an old reading.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      ctl.abort();
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [nonce]);

  const reload = useCallback(() => {
    setLoading(true);
    setNonce((n) => n + 1);
  }, []);
  return { metrics, history: hist, error, fetchedAt, loading, reload };
}

export { bytes, duration, micros, num0, num1, rateSeries, series } from './format';
