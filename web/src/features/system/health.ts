/*
 * System health: turns the readings the System page already has (the /api/metrics payload, this tab's live
 * connection, the Bates fit times) into named checks with a tier each, and one overall tier.
 *
 * Tiers, best to worst:
 *   Healthy   working as designed.
 *   Watch     working, but a figure is outside its normal range. Nothing breaks; worth a look if it persists.
 *   Degraded  data still reaches you, but late, partly, or through a fallback path.
 *   Down      live data is not reaching you, or the page cannot confirm that it is.
 *   Unknown   no reading yet to judge by (first load, or a figure missing from the payload).
 *
 * The overall tier is never an average (see `overallTier`): any critical check at Down makes the page Down, even when
 * every other check is Healthy. Supporting checks can raise the overall tier to Watch or Degraded but never to Down,
 * so a slow percentile cannot cry wolf and a healthy one cannot hide a disconnected stream. There is no numeric score.
 *
 * Pure: no React and no import that reads import.meta.env, so `health.check.ts` runs it under plain node.
 */
import type { ConnectionStatus } from '../../contexts/WebSocketContext';
import type { Metrics, Sample } from './metrics';
import { micros, num0, num1, REFRESH_MS } from './format';

export type Tier = 'ok' | 'watch' | 'degraded' | 'down' | 'unknown';

export const TIER_LABEL: Record<Tier, string> = { ok: 'Healthy', watch: 'Watch', degraded: 'Degraded', down: 'Down', unknown: 'Unknown' };

export const TIER_MEANING: Record<Tier, string> = {
  ok: 'Working as designed.',
  watch: 'Working, but a figure is outside its normal range. Worth a look if it persists.',
  degraded: 'Data still reaches you, but late, partly, or through a fallback path.',
  down: 'Live data is not reaching you, or the page cannot confirm that it is.',
  unknown: 'No reading yet to judge by.',
};

/** Sort order, worst first. Unknown sits between Degraded and Watch: "cannot confirm" is worse than a minor drift. */
const SEVERITY: Record<Tier, number> = { down: 4, degraded: 3, unknown: 2, watch: 1, ok: 0 };
export const worse = (a: Tier, b: Tier): Tier => (SEVERITY[b] > SEVERITY[a] ? b : a);

// ---------------------------------------------------------------- thresholds

/** Seconds between metric polls. */
const POLL_S = REFRESH_MS / 1000;

/**
 * The metrics endpoint itself. One failed poll keeps showing the previous reading (Degraded); 30 s without a good
 * reading (six polls) means nothing the page shows about the server is current any more (Down). A reading older than
 * four polls with no error means requests are hanging (Watch).
 */
export const METRICS_AGE_S = { watch: 4 * POLL_S, down: 30 };

/**
 * Data age: seconds since the newest Deribit update reached the server's store. Every option streams from its own
 * ticker (about 1,800 updates/s across ~2,200 options), so the newest update anywhere is normally a fraction of a second
 * old, and the server publishes a diff every 100 ms.
 *   Healthy  < 2 s   a GC pause, a network blip or a handful of missed publish ticks is ordinary jitter.
 *   Watch    < 5 s   a real gap in the stream, but not yet older than this tab's own 5 s HTTP fallback poll.
 *   Degraded < 30 s  the stream is now staler than polling would be; prices are visibly late.
 *   Down     >= 30 s the server's own readiness probe (/health/ready) and the status bar call data stale at 30 s.
 */
export const DATA_AGE_S = { watch: 2, degraded: 5, down: 30 };

/**
 * Share of tracked contracts that have a mark. New listings and far strikes can wait a moment for their first mark,
 * so a few percent missing is normal. No contract priced at all is Down.
 *   Healthy >= 98%, Watch >= 80%, Degraded below that, Down at zero.
 */
export const PRICED_SHARE = { ok: 0.98, watch: 0.8 };

/**
 * Publisher stall. It sends one batch per tick (100 ms) but skips ticks with nothing new, so a low rate is normal in a
 * quiet market. Judged over the last ~10 s of server uptime (two polls): no batch at all while the feed delivered new
 * messages is a stall (Down); no batch and no new messages is idle (Watch, the stream checks explain why).
 */
export const PUBLISHER_WINDOW_S = 10;

/**
 * Redis fallbacks: batches whose Redis write failed or timed out (2 s) and went straight to this server's browsers.
 * The counter is cumulative since the service started, so only the change over the readings this page has watched
 * (up to 10 minutes) counts as current. Any new fallback is Watch; 10% or more of the batches in that window is
 * Degraded (other servers' browsers and the warm-restart copy fall behind). With a single reading, a lifetime share of
 * 1% or more is Watch.
 */
export const REDIS_FALLBACK_SHARE = { degraded: 0.1, lifetimeWatch: 0.01 };

/**
 * History writes: the worker snapshots the store to TimescaleDB once a minute (PERSIST_INTERVAL in cmd/server), and its
 * error counter is cumulative since start, like the Redis one, so it gets the same rule: only errors while this page
 * watches are current (Degraded, since each one is a missing minute of history). With a single reading, a lifetime share
 * of 1% or more of the attempts is Watch. Errors from before the page opened are reported but raise no tier.
 */
export const PERSIST_INTERVAL_S = 60;
export const WRITE_ERROR_SHARE = { lifetimeWatch: 0.01 };

/**
 * Stream handling, 99th percentile, as a share of the publish interval: handling that eats into the tick delays the
 * batch. Healthy below 5% of the tick (5 ms at 100 ms), Watch below 25% (25 ms), Degraded from there.
 */
export const HANDLING_P99_SHARE = { watch: 0.05, degraded: 0.25 };

/**
 * Exchange to store, 95th percentile (Deribit's timestamp to our store; includes clock skew). Deribit stamps ticker
 * and quote messages with the time of the book event, not the send time, and its own publish delay already puts the
 * 95th at ~1.2-1.4 s measured from a host 17 ms away. Watch from 3 s, Degraded from 10 s.
 */
export const FRESHNESS_P95_US = { watch: 3_000_000, degraded: 10_000_000 };

/** Go runtime. GC share of CPU since start: Watch from 5%, Degraded from 15%. Goroutines: Watch above 200, Degraded above 1,000 (a leak). */
export const GC_CPU_SHARE = { watch: 0.05, degraded: 0.15 };
export const GOROUTINES = { watch: 200, degraded: 1000 };

/** The server refits Bates every 15 s; a fit over 10 minutes old (about 40 missed refits) is Watch. A fit that cannot be read at all is Degraded (rich/cheap flags go blank). */
export const FIT_STALE_MS = 10 * 60_000;

// ---------------------------------------------------------------- types

export type CheckId = 'metrics' | 'stream' | 'age' | 'priced' | 'tab' | 'publisher' | 'redis' | 'writes' | 'handling' | 'freshness' | 'runtime' | 'fits';

export interface Check {
  id: CheckId;
  label: string;
  /** Critical checks set the overall tier directly; supporting ones are capped at Degraded. */
  critical: boolean;
  tier: Tier;
  /** The current reading, short. */
  value: string;
  /** A muted second line under the value. */
  note?: string;
  /** The thresholds the reading is judged against, short. */
  rule: string;
  /** What the check measures and why the thresholds sit where they do (tooltip). */
  about: string;
  /** A clause for the summary sentence when the check is not Healthy. */
  problem?: string;
}

export interface FitInput {
  u: string;
  fittedAt: number | null;
  hasData: boolean;
  error: string | null;
}

export interface HealthInput {
  /** Client time, ms. */
  now: number;
  metrics: Metrics | null;
  /** Readings this page has seen, oldest first, all from one server run. */
  history: Sample[];
  fetchError: string | null;
  /** Client time of the last good reading. */
  fetchedAt: number | null;
  tab: { status: ConnectionStatus; gaps: number };
  fits: FitInput[];
}

export interface Health {
  tier: Tier;
  /** One plain-language sentence. */
  sentence: string;
  critical: Check[];
  supporting: Check[];
  counts: Record<Tier, number>;
}

// ---------------------------------------------------------------- helpers

const s1 = (v: number) => `${num1(v)} s`;
function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s ago`;
  const m = Math.round(s / 60);
  return m < 90 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
}
const plural = (n: number, one: string, many = `${one}s`) => `${num0(n)} ${n === 1 ? one : many}`;

/** Change of a cumulative counter over the readings seen (null with fewer than two). */
function delta(h: Sample[], get: (m: Metrics) => number | undefined): { d: number; minutes: number } | null {
  if (h.length < 2) return null;
  const a = get(h[0].m);
  const b = get(h[h.length - 1].m);
  if (a === undefined || b === undefined) return null;
  return { d: Math.max(0, b - a), minutes: Math.max(1, Math.round((h[h.length - 1].at - h[0].at) / 60_000)) };
}

/** The reading that opens the publisher window: the latest one at least PUBLISHER_WINDOW_S of uptime before the last. */
function windowStart(h: Sample[], minSpanS: number): Sample | null {
  const last = h[h.length - 1];
  for (let i = h.length - 2; i >= 0; i--) if (last.m.uptime_seconds - h[i].m.uptime_seconds >= PUBLISHER_WINDOW_S) return h[i];
  const first = h[0];
  return h.length >= 2 && last.m.uptime_seconds - first.m.uptime_seconds >= minSpanS ? first : null;
}

function band(v: number, t: { watch: number; degraded: number; down?: number }): Tier {
  if (t.down !== undefined && v >= t.down) return 'down';
  return v >= t.degraded ? 'degraded' : v >= t.watch ? 'watch' : 'ok';
}

// ---------------------------------------------------------------- checks

const ABOUT = {
  metrics: 'Whether this page can read /api/metrics, which every server-side check below depends on. Read every 5 seconds.',
  stream: 'The Deribit WebSocket connections that deliver every option’s ticker (quotes, sizes, mark, implied vol, open interest, volume) as it changes. Without them prices stop updating.',
  age: 'Seconds since the newest Deribit update reached our server. Every option streams from its own ticker, so across ~2,200 options the newest update is normally a fraction of a second old. Healthy below 2 s (a pause or a few missed publish ticks), Watch below 5 s (a real gap, but still younger than this tab’s 5 s HTTP fallback poll), Degraded below 30 s (staler than polling would be), Down from 30 s, the same limit the server’s readiness probe uses.',
  priced: 'Tracked contracts that have a mark. A few new or far strikes can wait for their first mark, so Healthy is 98% or more; Watch from 80%; Degraded below; Down when none are priced.',
  tab: 'This browser’s own connection. Live streams every batch; Polling fetches over HTTP every 5 s, so prices can lag; Offline gets nothing.',
  publisher: 'The server sends a batch of changes at most once per publish interval (about 100 ms), skipping ticks with nothing new. Down if no batch went out over the last ~10 s while new data kept arriving.',
  redis: 'Redis relays each batch to the WebSocket servers and keeps a warm copy for restarts. A fallback is a batch whose Redis write failed and went straight to this server’s browsers instead, so you still got it. Only fallbacks while this page has been watching count: Watch for any, Degraded from 10% of batches.',
  writes: 'Snapshots written to TimescaleDB for the price and IV history charts, once a minute. Only errors while this page has been watching count: Degraded for any (each is a missing minute of history). Errors from before it opened are listed and raise no tier, unless they are 1% or more of all writes since start (Watch) before a second reading arrives.',
  handling: 'Time to process one stream message, 99th percentile, against the publish interval (about 100 ms): Healthy below 5% of it, Watch below 25%, Degraded from there; the thresholds shown on the check follow the interval the server reports.',
  freshness: 'Deribit’s timestamp to our store, 95th percentile (includes clock skew). Deribit stamps each update with the time of the book event, so its own publish delay is part of this: about 1.2 s at the 95th is normal. Healthy below 3 s, Watch below 10 s, Degraded from 10 s.',
  runtime: 'Go service health: share of CPU spent on garbage collection since start (Watch from 5%, Degraded from 15%) and goroutine count (Watch above 200, Degraded above 1,000, a likely leak).',
  fits: 'The Bates model the server refits every 15 s; rich and cheap flags across the site come from it. Watch if a fit is older than 10 minutes, Degraded if it cannot be read. Details on the Volatility page.',
};

function metricsCheck(i: HealthInput, readingAgeS: number | null): Check {
  const base = { id: 'metrics' as const, label: 'Metrics endpoint', critical: true, rule: 'Degraded on a failed read, Down after 30 s', about: ABOUT.metrics };
  if (!i.metrics || readingAgeS === null) {
    return i.fetchError
      ? { ...base, tier: 'down', value: 'Not answering', note: i.fetchError, problem: 'the metrics endpoint is not answering, so the server’s state cannot be checked' }
      : { ...base, tier: 'unknown', value: 'Waiting', note: 'First reading loading' };
  }
  const note = `Last reading ${ago(readingAgeS * 1000)}`;
  if (i.fetchError) {
    return readingAgeS < METRICS_AGE_S.down
      ? { ...base, tier: 'degraded', value: 'Failing', note, problem: `the last metrics read failed, so the figures are from ${ago(readingAgeS * 1000)}` }
      : { ...base, tier: 'down', value: 'Not answering', note, problem: `the metrics endpoint has not answered for ${Math.round(readingAgeS)} s, so the server’s state cannot be checked` };
  }
  if (readingAgeS >= METRICS_AGE_S.down) return { ...base, tier: 'down', value: 'No reading', note, problem: `no metrics reading for ${Math.round(readingAgeS)} s` };
  if (readingAgeS >= METRICS_AGE_S.watch) return { ...base, tier: 'watch', value: 'Slow', note, problem: 'metrics reads are slow to come back' };
  return { ...base, tier: 'ok', value: 'Answering', note: readingAgeS < 2 ? 'Read just now' : note };
}

/** Checks judged from the server's metrics. `m` is a reading recent enough to trust. */
function serverChecks(m: Metrics, h: Sample[]): Check[] {
  const feed = m.pipeline?.feed;
  const pub = m.pipeline?.publisher;
  const tickMs = pub?.interval_ms || 100;
  const out: Check[] = [];

  // Deribit stream
  {
    const base = { id: 'stream' as const, label: 'Deribit stream', critical: true, rule: 'Down if disconnected', about: ABOUT.stream };
    if (!feed) out.push({ ...base, tier: 'unknown', value: '—', note: 'Not in the metrics' });
    else if (!feed.connected) out.push({ ...base, tier: 'down', value: 'Disconnected', note: `${plural(feed.reconnects, 'reconnect')} since start`, problem: 'the Deribit stream is disconnected, so prices are not updating' });
    else {
      const rc = delta(h, (x) => x.pipeline?.feed.reconnects);
      out.push(
        rc && rc.d > 0
          ? { ...base, tier: 'watch', value: 'Connected', note: `${plural(rc.d, 'reconnect')} in ${rc.minutes} min`, problem: `the Deribit stream reconnected ${plural(rc.d, 'time')} in the last ${rc.minutes} min` }
          : { ...base, tier: 'ok', value: 'Connected', note: `${feed.shards ? `${plural(feed.shards, 'connection')}, ` : ''}${plural(feed.channels, 'channel')}, ${plural(feed.reconnects, 'reconnect')} since start` },
      );
    }
  }

  // Data age
  {
    const base = { id: 'age' as const, label: 'Data age', critical: true, rule: 'Watch ≥ 2 s, Degraded ≥ 5 s, Down ≥ 30 s', about: ABOUT.age };
    const age = feed?.data_age_seconds;
    if (age === undefined) out.push({ ...base, tier: 'unknown', value: '—', note: 'Not in the metrics' });
    else if (age < 0)
      out.push(
        m.uptime_seconds >= DATA_AGE_S.down
          ? { ...base, tier: 'down', value: 'No data', note: 'Nothing received since start', problem: 'no market data has arrived since the server started' }
          : { ...base, tier: 'unknown', value: 'No data yet', note: 'Server just started' },
      );
    else {
      const tier = band(age, DATA_AGE_S);
      const problem =
        tier === 'watch' ? `the newest update is ${s1(age)} old` : tier === 'degraded' ? `prices are ${s1(age)} old` : tier === 'down' ? `prices are stale: the newest update is ${s1(age)} old` : undefined;
      out.push({ ...base, tier, value: s1(age), note: 'Newest exchange update', problem });
    }
  }

  // Contracts priced
  {
    const base = { id: 'priced' as const, label: 'Contracts priced', critical: true, rule: 'Watch < 98%, Degraded < 80%, Down at 0', about: ABOUT.priced };
    if (!feed) out.push({ ...base, tier: 'unknown', value: '—', note: 'Not in the metrics' });
    else {
      const { priced, tracked } = feed;
      const share = tracked ? priced / tracked : 0;
      const value = `${num0(priced)} / ${num0(tracked)}`;
      const note = tracked ? `${num1(share * 100)}% of tracked` : 'None tracked';
      if (!tracked) out.push({ ...base, tier: 'down', value, note, problem: 'no contracts are tracked' });
      else if (!priced) out.push({ ...base, tier: 'down', value, note, problem: 'no contracts are priced' });
      else {
        const tier: Tier = share >= PRICED_SHARE.ok ? 'ok' : share >= PRICED_SHARE.watch ? 'watch' : 'degraded';
        out.push({ ...base, tier, value, note, problem: tier === 'ok' ? undefined : `only ${num0(priced)} of ${num0(tracked)} contracts are priced` });
      }
    }
  }

  // Publisher
  {
    const base = { id: 'publisher' as const, label: 'Publisher', critical: true, rule: 'Down if no batch in 10 s', about: ABOUT.publisher };
    if (!pub) out.push({ ...base, tier: 'unknown', value: '—', note: 'Not in the metrics' });
    else {
      const start = windowStart(h, (3 * tickMs) / 1000);
      const last = h[h.length - 1];
      if (start && last) {
        const dt = last.m.uptime_seconds - start.m.uptime_seconds;
        const sent = (last.m.pipeline?.publisher.batches ?? 0) - (start.m.pipeline?.publisher.batches ?? 0);
        const arrived = (last.m.pipeline?.feed.messages ?? 0) - (start.m.pipeline?.feed.messages ?? 0);
        if (sent > 0) out.push({ ...base, tier: 'ok', value: `${num1(sent / dt)} batches/s`, note: `Seq ${num0(pub.last_seq ?? pub.batches)}` });
        else if (arrived > 0)
          out.push({ ...base, tier: 'down', value: 'Stalled', note: `No batch in ${Math.round(dt)} s`, problem: `the publisher has sent nothing for ${Math.round(dt)} s although new data arrived` });
        else out.push({ ...base, tier: 'watch', value: 'Idle', note: `Nothing new in ${Math.round(dt)} s`, problem: 'the publisher is idle because nothing new arrived' });
      } else if (pub.batches > 0) {
        // One reading: judge on the lifetime count; the stall test needs a second reading.
        out.push({ ...base, tier: 'ok', value: `${num0(pub.batches)} batches`, note: 'Since start; rate after the next reading' });
      } else if (m.uptime_seconds >= PUBLISHER_WINDOW_S * 3) {
        out.push({ ...base, tier: 'down', value: 'Nothing sent', note: 'No batch since start', problem: 'the publisher has not sent a batch since the server started' });
      } else out.push({ ...base, tier: 'unknown', value: 'Starting', note: 'Server just started' });
    }
  }

  // Redis (supporting)
  {
    const base = { id: 'redis' as const, label: 'Redis', critical: false, rule: 'Watch on new fallbacks, Degraded ≥ 10%', about: ABOUT.redis };
    if (!pub) out.push({ ...base, tier: 'unknown', value: '—', note: 'Not in the metrics' });
    else if (!pub.redis_configured)
      out.push({ ...base, tier: 'watch', value: 'Not configured', note: 'Updates delivered locally', problem: 'Redis is not configured, so updates reach only this server’s browsers' });
    else {
      const fb = delta(h, (x) => x.pipeline?.publisher.redis_fallbacks);
      const bt = delta(h, (x) => x.pipeline?.publisher.batches);
      const total = pub.redis_fallbacks ?? 0;
      if (fb && bt) {
        const share = bt.d ? fb.d / bt.d : fb.d ? 1 : 0;
        const tier: Tier = !fb.d ? 'ok' : share >= REDIS_FALLBACK_SHARE.degraded ? 'degraded' : 'watch';
        out.push({
          ...base,
          tier,
          value: fb.d ? `${plural(fb.d, 'fallback')}` : 'No fallbacks',
          note: `In ${fb.minutes} min watched; ${num0(total)} since start`,
          problem: tier === 'ok' ? undefined : `Redis timed out on ${plural(fb.d, 'batch', 'batches')} in the last ${fb.minutes} min (delivered locally instead)`,
        });
      } else {
        const share = pub.batches ? total / pub.batches : 0;
        const tier: Tier = share >= REDIS_FALLBACK_SHARE.lifetimeWatch ? 'watch' : 'ok';
        out.push({
          ...base,
          tier,
          value: total ? `${plural(total, 'fallback')}` : 'No fallbacks',
          note: 'Since start; recent after the next reading',
          problem: tier === 'ok' ? undefined : `Redis has fallen back on ${num1(share * 100)}% of batches since start`,
        });
      }
    }
  }

  // History writes (supporting)
  {
    const base = { id: 'writes' as const, label: 'History writes', critical: false, rule: 'Degraded on new errors', about: ABOUT.writes };
    const pw = m.persistence_worker;
    if (!pw) out.push({ ...base, tier: 'unknown', value: '—', note: 'Not in the metrics' });
    else {
      const errs = pw.errors_count ?? 0;
      const d = delta(h, (x) => x.persistence_worker?.errors_count);
      if (d) {
        out.push(
          d.d > 0
            ? { ...base, tier: 'degraded', value: plural(d.d, 'error'), note: `In ${d.minutes} min watched; ${num0(errs)} since start`, problem: `history writes failed ${plural(d.d, 'time')} in the last ${d.minutes} min` }
            : { ...base, tier: 'ok', value: 'No errors', note: `In ${d.minutes} min watched; ${num0(errs)} since start` },
        );
      } else {
        const attempts = m.uptime_seconds > 0 ? m.uptime_seconds / PERSIST_INTERVAL_S : 0;
        const share = attempts > 0 ? errs / attempts : 0;
        const tier: Tier = share >= WRITE_ERROR_SHARE.lifetimeWatch ? 'watch' : 'ok';
        out.push({
          ...base,
          tier,
          value: errs ? plural(errs, 'error') : 'No errors',
          note: 'Since start; recent after the next reading',
          problem: tier === 'ok' ? undefined : `history writes have failed on ${num1(share * 100)}% of attempts since start`,
        });
      }
    }
  }

  // Stream handling, 99th (supporting)
  {
    const base = {
      id: 'handling' as const,
      label: 'Stream handling, 99th',
      critical: false,
      rule: `Watch ≥ ${micros(tickMs * 1000 * HANDLING_P99_SHARE.watch)}, Degraded ≥ ${micros(tickMs * 1000 * HANDLING_P99_SHARE.degraded)}`,
      about: ABOUT.handling,
    };
    const p99 = m.latency.p99_us;
    if (!m.latency.count) out.push({ ...base, tier: 'unknown', value: '—', note: 'No samples yet' });
    else {
      const tier = band(p99 / (tickMs * 1000), HANDLING_P99_SHARE);
      out.push({ ...base, tier, value: micros(p99), note: `Median ${micros(m.latency.p50_us)}`, problem: tier === 'ok' ? undefined : `stream handling is slow (99th ${micros(p99)})` });
    }
  }

  // Exchange to store, 95th (supporting)
  {
    const base = { id: 'freshness' as const, label: 'Exchange to store, 95th', critical: false, rule: 'Watch ≥ 3 s, Degraded ≥ 10 s', about: ABOUT.freshness };
    const p95 = m.data_freshness.p95_us;
    if (!m.data_freshness.count) out.push({ ...base, tier: 'unknown', value: '—', note: 'No samples yet' });
    else {
      const tier = band(p95, FRESHNESS_P95_US);
      out.push({ ...base, tier, value: micros(p95), note: `Median ${micros(m.data_freshness.p50_us)}`, problem: tier === 'ok' ? undefined : `updates take ${micros(p95)} to reach the server (95th)` });
    }
  }

  // Go runtime (supporting)
  {
    const base = { id: 'runtime' as const, label: 'Go runtime', critical: false, rule: 'Watch at GC ≥ 5% or > 200 goroutines', about: ABOUT.runtime };
    const rt = m.go_runtime;
    const gc = rt.gc_cpu_fraction;
    const gTier = gc === undefined ? 'ok' : band(gc, GC_CPU_SHARE);
    const nTier: Tier = rt.num_goroutine > GOROUTINES.degraded ? 'degraded' : rt.num_goroutine > GOROUTINES.watch ? 'watch' : 'ok';
    const tier = worse(gTier, nTier);
    const parts = [gTier !== 'ok' && gc !== undefined && `garbage collection takes ${num1(gc * 100)}% of CPU`, nTier !== 'ok' && `${num0(rt.num_goroutine)} goroutines are running`].filter(Boolean);
    out.push({
      ...base,
      tier,
      value: `${num0(rt.num_goroutine)} goroutines`,
      note: gc === undefined ? `Last GC pause ${num1(rt.gc_pause_ms)} ms` : `GC ${(gc * 100).toFixed(gc < 0.01 ? 3 : 1)}% of CPU`,
      problem: parts.length ? parts.join(' and ') : undefined,
    });
  }
  return out;
}

/** Server checks without a trustworthy reading: Unknown, showing the last known value when there is one. */
function unknownServerChecks(m: Metrics | null, h: Sample[], readingAgeS: number | null): Check[] {
  const shape = serverChecks(m ?? EMPTY_METRICS, m ? h : []);
  return shape.map((c) =>
    m
      ? { ...c, tier: 'unknown', note: `Last known ${ago((readingAgeS ?? 0) * 1000)}`, problem: undefined }
      : { ...c, tier: 'unknown', value: '—', note: 'No reading', problem: undefined },
  );
}

/** A shape-only reading used to label checks before any reading exists. */
const EMPTY_METRICS: Metrics = {
  go_runtime: { num_goroutine: 0, gc_pause_ms: 0, num_gc: 0, heap_alloc: 0, heap_inuse: 0, alloc_rate_mb_sec: 0 },
  latency: { p50_us: 0, p95_us: 0, p99_us: 0, count: 0, throughput_per_sec: 0 },
  data_freshness: { p50_us: 0, p95_us: 0, p99_us: 0, count: 0 },
  uptime_seconds: 0,
};

function tabCheck(tab: HealthInput['tab']): Check {
  const base = { id: 'tab' as const, label: 'This tab', critical: true, rule: 'Degraded polling, Down offline', about: ABOUT.tab };
  const note = `${plural(tab.gaps, 'gap')} since load`;
  switch (tab.status) {
    case 'live':
      return { ...base, tier: 'ok', value: 'Live', note };
    case 'connecting':
      return { ...base, tier: 'watch', value: 'Connecting', note, problem: 'this tab is connecting to the live stream' };
    case 'polling':
      return { ...base, tier: 'degraded', value: 'Polling', note: 'Over HTTP every 5 s', problem: 'this tab lost its live stream and polls every 5 s, so prices can lag by up to 5 s' };
    default:
      return { ...base, tier: 'down', value: 'Offline', note: 'No data from the server', problem: 'this tab cannot reach the server' };
  }
}

function fitsCheck(fits: FitInput[], now: number): Check {
  const base = { id: 'fits' as const, label: 'Bates fits', critical: false, rule: 'Watch if older than 10 min', about: ABOUT.fits };
  if (!fits.length) return { ...base, tier: 'unknown', value: '—', note: 'Not loaded' };
  let tier: Tier = 'ok';
  const parts: string[] = [];
  const stale: string[] = [];
  const missing: string[] = [];
  for (const f of fits) {
    if (!f.hasData) {
      tier = worse(tier, f.error ? 'degraded' : 'unknown');
      parts.push(`${f.u} ${f.error ? 'missing' : 'loading'}`);
      if (f.error) missing.push(f.u);
      continue;
    }
    if (f.fittedAt === null) {
      parts.push(`${f.u} current`);
      continue;
    }
    const age = now - f.fittedAt;
    if (age > FIT_STALE_MS) {
      tier = worse(tier, 'watch');
      stale.push(f.u);
    }
    parts.push(`${f.u} ${ago(age)}`);
  }
  const problem = missing.length ? `the ${missing.join(' and ')} Bates fit cannot be read` : stale.length ? `the ${stale.join(' and ')} Bates fit is over 10 minutes old` : undefined;
  return { ...base, tier, value: tier === 'ok' ? 'Current' : tier === 'watch' ? 'Stale' : tier === 'degraded' ? 'Missing' : 'Loading', note: parts.join(', '), problem };
}

// ---------------------------------------------------------------- overall

/**
 * The overall tier, in this order (first match wins):
 *   1. any critical check Down              -> Down
 *   2. any check Degraded                   -> Degraded   (supporting checks are capped here)
 *   3. any critical check Unknown           -> Unknown    (cannot confirm the essentials yet)
 *   4. any check Watch                      -> Watch
 *   5. otherwise                            -> Healthy
 * A supporting check never reads Down (capped at Degraded) and a supporting Unknown is ignored.
 */
export function overallTier(checks: Check[]): Tier {
  const has = (t: Tier, criticalOnly = false) => checks.some((c) => c.tier === t && (!criticalOnly || c.critical));
  if (has('down', true)) return 'down';
  if (has('degraded') || checks.some((c) => !c.critical && c.tier === 'down')) return 'degraded';
  if (has('unknown', true)) return 'unknown';
  if (has('watch')) return 'watch';
  return 'ok';
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function sentence(tier: Tier, all: Check[], m: Metrics | null, fetchError: string | null): string {
  const byId = new Map(all.map((c) => [c.id, c]));
  const feed = m?.pipeline?.feed;
  const flowing = () => {
    const age = feed && feed.data_age_seconds >= 0 ? `${s1(feed.data_age_seconds)} old` : null;
    const priced = feed ? (feed.priced === feed.tracked ? `all ${num0(feed.tracked)} contracts priced` : `${num0(feed.priced)} of ${num0(feed.tracked)} contracts priced`) : null;
    return [age, priced].filter(Boolean).join(', ');
  };
  const at = (t: Tier) => all.filter((c) => c.tier === t && c.problem).sort((a, b) => Number(b.critical) - Number(a.critical));
  const list = (cs: Check[]) => {
    const head = cs.slice(0, 2).map((c) => c.problem!);
    const more = cs.length - head.length;
    return head.join('; ') + (more > 0 ? `; ${plural(more, 'more issue')} below` : '');
  };
  if (tier === 'unknown') {
    if (!m && !fetchError) return 'Waiting for the first metrics reading.';
    const unknown = all.filter((c) => c.critical && c.tier === 'unknown').map((c) => c.label.toLowerCase());
    return `Cannot confirm the state yet: no reading for ${unknown.join(', ')}.`;
  }
  const tab = byId.get('tab');
  if (tier === 'ok') return `Live data is flowing: ${flowing()}${tab?.tier === 'ok' ? ', and this tab is live' : ''}.`;
  const essentialsFine = all.every((c) => !c.critical || c.tier === 'ok' || c.tier === 'watch');
  const problems = list(at(tier));
  if (essentialsFine) return `Live data is flowing (${flowing()}), but ${problems}.`;
  return `${capitalize(problems)}.`;
}

/** All checks plus the overall tier and sentence. Lists are sorted worst first; ties keep their natural order. */
export function assessHealth(i: HealthInput): Health {
  const readingAgeS = i.fetchedAt !== null ? Math.max(0, (i.now - i.fetchedAt) / 1000) : null;
  const metrics = metricsCheck(i, readingAgeS);
  const trusted = i.metrics && readingAgeS !== null && readingAgeS < METRICS_AGE_S.down;
  const server = trusted ? serverChecks(i.metrics!, i.history) : unknownServerChecks(i.metrics, i.history, readingAgeS);
  // Supporting checks never read Down (see overallTier).
  const all = [metrics, ...server, tabCheck(i.tab), fitsCheck(i.fits, i.now)].map((c) => (!c.critical && c.tier === 'down' ? { ...c, tier: 'degraded' as Tier } : c));
  const tier = overallTier(all);
  const counts: Record<Tier, number> = { ok: 0, watch: 0, degraded: 0, down: 0, unknown: 0 };
  for (const c of all) counts[c.tier]++;
  const order = (cs: Check[]) => cs.map((c, k) => [c, k] as const).sort((a, b) => SEVERITY[b[0].tier] - SEVERITY[a[0].tier] || a[1] - b[1]).map(([c]) => c);
  const critOrder: CheckId[] = ['metrics', 'stream', 'age', 'tab', 'priced', 'publisher'];
  const critical = order(critOrder.map((id) => all.find((c) => c.id === id)!).filter(Boolean));
  const supporting = order(all.filter((c) => !c.critical));
  return { tier, sentence: sentence(tier, all, trusted ? i.metrics : null, i.fetchError), critical, supporting, counts };
}

/** Tier of one check by id, for tiles elsewhere on the page that show the same figure. */
export function tierOf(h: Health, id: CheckId): Tier {
  return [...h.critical, ...h.supporting].find((c) => c.id === id)?.tier ?? 'unknown';
}
