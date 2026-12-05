import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLive } from '../../data/hooks';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { useModel } from '../../lib/useModel';
import { useNow } from '../../lib/useNow';
import { GuideLink } from '../guide/GuideLink';
import { SectionHead, Term } from '../../ui/data';
import { Button, Empty, Panel, SkeletonRows } from '../../ui/primitives';
import { useScrollFade } from '../../ui/chart';
import { PIN, cx } from '../../ui/util';
import { bytes, duration, micros, num0, num1, rateSeries, series, useMetrics, type Metrics, type Sample } from './metrics';
import { Spark } from './Spark';
import { assessHealth, FIT_STALE_MS, GOROUTINES, tierOf, type Tier } from './health';
import { HealthSummary } from './HealthSummary';

/** Seconds between metric polls (see metrics.ts), for the sparkline hover. */
const STEP_S = 5;
/** The Go service gives each Bates calibration this long (internal/model/calibrate.go). */
const FIT_BUDGET_MS = 3000;
const DASH = '—';

/** A check's tier as a text colour (Watch and Degraded both amber; Unknown uncoloured). */
const toneOf = (t: Tier): string | undefined => (t === 'ok' ? 'text-pos' : t === 'down' ? 'text-neg' : t === 'unknown' ? undefined : 'text-warn');
/** A cumulative counter beside its health check: plain while the check is healthy (old counts only), its tier colour otherwise. */
const countToneOf = (t: Tier): string | undefined => (t === 'ok' ? 'text-fg' : toneOf(t));
/** Counters that should be zero: muted at zero, amber otherwise. */
const countTone = (n: number) => (n > 0 ? 'text-warn' : 'text-muted');

/*
 * Rows of the three lower panels share one grid: label (muted detail line under it), a fixed spark column
 * (empty when a row has no trend), and the value column, right-aligned on the panel's edge.
 */
const GRID = 'grid grid-cols-[minmax(0,1fr)_88px_auto] content-start items-center gap-x-3 px-3 py-0.5';
// Rows size to their content (a second muted line makes a row taller) so text never overlaps; at least 26px, more on tall screens.
const H = 'min-h-[26px] py-[3px] [@media(min-height:1000px)]:min-h-[34px]';

function Row({ label, tip, sub, value, tone, trend }: { label: string; tip?: string; sub?: string; value: string; tone?: string; trend?: ReactNode }) {
  return (
    <>
      <div className={cx('flex min-w-0 flex-col justify-center text-[12px] leading-[15px] text-muted', H)}>
        <Term tip={tip}>{label}</Term>
        {sub && <span className="truncate text-[11px] leading-[13px] text-faint">{sub}</span>}
      </div>
      <div className={cx('flex items-center justify-end', H)}>{trend}</div>
      <div className={cx('num flex items-center justify-end text-[13px] whitespace-nowrap', H, tone ?? 'text-fg')}>{value}</div>
    </>
  );
}

function Trend({ values, fmt, label }: { values: number[]; fmt: (v: number) => string; label: string }) {
  return <Spark values={values} fmt={fmt} stepSeconds={STEP_S} label={label} className="h-[22px]! w-full" />;
}

/** Sub-head spanning the grid, one style for every group. */
function Group({ title, note }: { title: string; note?: string }) {
  return <SectionHead title={title} note={note} className="col-span-full pt-0.5" />;
}

/** Fallbacks seen while this page has watched (the server's counter is cumulative since start). */
/** Change of a cumulative counter over the readings this page has seen, for the "+N in M min" line. */
function watchedWindow(h: Sample[], counter: (m: Metrics) => number | undefined) {
  const seen = series(h, counter);
  const recent = seen.length >= 2 ? Math.max(0, seen[seen.length - 1] - seen[0]) : null;
  const minutes = h.length >= 2 ? Math.max(1, Math.round((h[h.length - 1].at - h[0].at) / 60_000)) : 0;
  return { recent, minutes };
}
const watchedSub = (w: { recent: number | null; minutes: number }) => (w.recent === null ? undefined : w.recent > 0 ? `+${num0(w.recent)} in ${w.minutes} min` : `none in ${w.minutes} min`);

const ago = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${num1(s / 3600)} h`;
};

interface Dist {
  p50: number;
  p95: number;
  p99: number;
  p999?: number;
  max?: number;
  n: number;
}

const quantile = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];

/**
 * Publish to this tab: each live message carries the server's publish time (ts), so the delay is this browser's
 * clock minus that. Samples are kept while this page is open (the last 600), and the 95th is trended once per poll.
 * It includes any clock offset between this machine and the server.
 */
function usePublishDelay(updatedAt: number | null, tick: number) {
  const buf = useRef<number[]>([]);
  const [spark, setSpark] = useState<number[]>([]);
  useEffect(() => {
    if (updatedAt === null) return;
    const d = Date.now() - updatedAt;
    // Anything beyond a minute is a snapshot, an HTTP poll or a skewed clock rather than a publish delay.
    if (d < -5000 || d > 60_000) return;
    buf.current = [...buf.current, Math.max(0, d) * 1000].slice(-600);
  }, [updatedAt]);
  useEffect(() => {
    if (buf.current.length < 5) return;
    const s = [...buf.current].sort((a, b) => a - b);
    setSpark((x) => [...x, quantile(s, 0.95)].slice(-120));
  }, [tick]);
  const s = [...buf.current].sort((a, b) => a - b);
  const dist: Dist | null = s.length >= 5 ? { p50: quantile(s, 0.5), p95: quantile(s, 0.95), p99: quantile(s, 0.99), p999: quantile(s, 0.999), max: s[s.length - 1], n: s.length } : null;
  return { dist, spark };
}

const COLS = ['Median', '95th', '99th', '99.9th', 'Max', 'Samples'];
const TDN = 'num px-3 text-right whitespace-nowrap';

function Cell({ v }: { v: number | undefined }) {
  return <td className={TDN}>{v === undefined || v <= 0 ? <span className="text-faint">{DASH}</span> : micros(v)}</td>;
}

function StageRow({ label, tip, d, spark }: { label: string; tip: string; d: Dist | null; spark: number[] }) {
  return (
    <tr className="h-8 border-t border-line/60">
      <th scope="row" className={cx(PIN, 'bg-panel py-1 pr-2 pl-3 text-left text-[12px] font-normal whitespace-nowrap text-muted')}>
        <Term tip={tip}>{label}</Term>
      </th>
      <Cell v={d?.p50} />
      <Cell v={d?.p95} />
      <Cell v={d?.p99} />
      <Cell v={d?.p999} />
      <Cell v={d?.max} />
      <td className={cx(TDN, 'text-muted')}>{d ? num0(d.n) : DASH}</td>
      <td className="min-w-[160px] py-1 pr-3 pl-3">
        <Spark values={spark} fmt={micros} stepSeconds={STEP_S} label={`${label}, 95th percentile`} />
      </td>
    </tr>
  );
}

function LatencyPanel({ m, h, live, tick }: { m: Metrics; h: Sample[]; live: ReturnType<typeof useLive>; tick: number }) {
  const l = m.latency;
  const f = m.data_freshness as Metrics['data_freshness'] & { p999_us?: number; max_us?: number };
  const pub = usePublishDelay(live.updatedAt, tick);
  const scroller = useScrollFade<HTMLDivElement>();
  return (
    <Panel title="Latency" actions={<span className="text-[11px] text-muted">exchange → store → publish → this tab; trend is the 95th, this session</span>} className="md:col-span-2 xl:col-span-3">
      <div ref={scroller} className="od-fade-r overflow-x-auto">
        <table className="w-full min-w-[760px] text-[13px]">
          <thead>
            <tr className="text-[11px] text-muted">
              <th scope="col" className={cx(PIN, 'bg-panel py-1 pr-2 pl-3 text-left font-normal')}>
                Stage
              </th>
              {COLS.map((c) => (
                <th key={c} scope="col" className="px-3 py-1 text-right font-normal whitespace-nowrap">
                  {c}
                </th>
              ))}
              <th scope="col" className="w-full py-1 pr-3 pl-3 text-left font-normal">
                95th trend
              </th>
            </tr>
          </thead>
          <tbody>
            <StageRow
              label="Exchange to store"
              tip="From the exchange's timestamp on a quote to the update landing in the service, over its last 5,000 updates."
              d={{ p50: f.p50_us, p95: f.p95_us, p99: f.p99_us, p999: f.p999_us, max: f.max_us, n: f.count }}
              spark={series(h, (x) => x.data_freshness.p95_us)}
            />
            <StageRow
              label="Stream handling"
              tip="The service's own time to process one stream update, over its last 10,000 updates."
              d={{ p50: l.p50_us, p95: l.p95_us, p99: l.p99_us, p999: l.p999_us, max: l.max_us, n: l.count }}
              spark={series(h, (x) => x.latency.p95_us)}
            />
            <StageRow
              label="Publish to this tab"
              tip="This browser's clock minus the server's publish time on each live message, measured here while this page is open. It includes any clock offset between this machine and the server, so read it as an upper bound."
              d={pub.dist}
              spark={pub.spark}
            />
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

function ThroughputPanel({ m, h }: { m: Metrics; h: Sample[] }) {
  const feed = m.pipeline?.feed;
  const pub = m.pipeline?.publisher;
  const rate = (xs: number[]) => (xs.length ? xs[xs.length - 1] : null);
  const fmtRate = (v: number) => `${num1(v)}/s`;
  const fmtBytes = (v: number) => `${bytes(v)}/s`;
  const msg = rateSeries(h, (x) => x.pipeline?.feed.messages);
  const batches = rateSeries(h, (x) => x.pipeline?.publisher.batches);
  const kb = rateSeries(h, (x) => x.pipeline?.publisher.bytes_published);
  const handled = series(h, (x) => x.latency.throughput_per_sec);
  const show = (v: number | null, f: (v: number) => string) => (v === null ? DASH : f(v));
  const perBatch = pub && pub.batches ? pub.options_sent / pub.batches : 0;
  return (
    <Panel title="Throughput" actions={<span className="text-[11px] text-muted">current, with this session's trend</span>}>
      <div className={GRID}>
        <Row label="Messages in" tip="Deribit stream messages received by the service." sub={`${num0(feed?.messages ?? 0)} total`} value={show(rate(msg), fmtRate)} trend={<Trend values={msg} fmt={fmtRate} label="Messages in" />} />
        <Row label="Updates handled" tip="Updates the service processes per second, as measured by its latency window." value={`${num1(m.latency.throughput_per_sec)}/s`} trend={<Trend values={handled} fmt={fmtRate} label="Updates handled" />} />
        <Row label="Batches out" tip="The publisher sends one batched diff per tick." sub={`${num0(pub?.batches ?? 0)} total`} value={show(rate(batches), fmtRate)} trend={<Trend values={batches} fmt={fmtRate} label="Batches out" />} />
        <Row label="Published" tip="Bytes of batch payload per second, before compression." sub={`${bytes(pub?.bytes_published ?? 0)} total`} value={show(rate(kb), fmtBytes)} trend={<Trend values={kb} fmt={fmtBytes} label="Published" />} />
        <Row label="Browsers connected" tip="Open WebSocket connections to the service." value={num0(m.pipeline?.clients ?? 0)} />
        <Row label="Channels" tip="Deribit stream channels the service is subscribed to." value={num0(feed?.channels ?? 0)} />
        <Row label="Options per batch" tip="Average changed contracts per batch since the service started." value={num1(perBatch)} />
      </div>
    </Panel>
  );
}

const redisTip =
  'Redis relays each update batch from the Go service to the WebSocket servers and keeps the latest quote of every contract so a restart starts warm. A fallback is a batch whose Redis write failed or took over 2 seconds; it went straight to the browsers on this server, so you still got it. The count is cumulative since the service started.';

function ReliabilityPanel({ m, h, live, tone }: { m: Metrics; h: Sample[]; live: ReturnType<typeof useLive>; tone: { redis?: string; writes?: string } }) {
  const feed = m.pipeline?.feed;
  const pub = m.pipeline?.publisher;
  const redis = watchedWindow(h, (x) => x.pipeline?.publisher.redis_fallbacks);
  const writes = watchedWindow(h, (x) => x.persistence_worker?.errors_count);
  const fb = pub?.redis_fallbacks ?? 0;
  const err = pub?.last_redis_error || 'None';
  const errors = m.persistence_worker?.errors_count ?? 0;
  const snapPerMin = m.uptime_seconds > 0 ? ((m.persistence_worker?.snapshots_written ?? 0) / m.uptime_seconds) * 60 : null;
  const restPoll = series(h, (x) => x.pipeline?.feed.last_poll_ms);
  const reconnects = feed?.reconnects ?? 0;
  return (
    <Panel title="Reliability">
      <div className={GRID}>
        <Group title="Sequence" note="this tab" />
        <Row label="Gaps" tip="Missing batches this browser noticed since the page loaded (a jump in the sequence number)." value={num0(live.gaps)} tone={countTone(live.gaps)} />
        <Row label="Resyncs requested" tip="Snapshots this browser asked for after a gap." value={num0(live.resyncs)} tone={countTone(live.resyncs)} />
        <Row label="Resyncs served" tip="Snapshots the server re-sent to any client since start." value={num0(m.pipeline?.ws_resyncs ?? 0)} tone={countTone(m.pipeline?.ws_resyncs ?? 0)} />
        <Group title="Feed" />
        <Row label="Stream reconnects" tip="Times the Deribit stream reconnected since the service started; each is a short gap." value={num0(reconnects)} tone={countTone(reconnects)} />
        <Row
          label="REST poll"
          tip="Order books come from a periodic REST poll; marks and IV come from the stream. The value is how long the last poll took."
          sub={`every ${feed?.poll_interval_s ?? DASH} s`}
          value={`${feed?.last_poll_ms ?? DASH} ms`}
          trend={<Trend values={restPoll} fmt={(v) => `${num0(v)} ms`} label="REST poll" />}
        />
        <Group title="Redis and history" />
        <Row
          label="Redis fallbacks"
          tip={redisTip}
          sub={watchedSub(redis)}
          value={num0(fb)}
          tone={fb > 0 ? tone.redis ?? 'text-warn' : 'text-muted'}
        />
        <Row label="Last Redis error" value={err.length > 26 ? `${err.slice(0, 25)}…` : err} tone={err === 'None' ? 'text-muted' : undefined} />
        <Row label="History write errors" tip="Failed once-a-minute history writes since the service started. Only ones while this page watches raise the health tier." sub={watchedSub(writes)} value={num0(errors)} tone={errors > 0 ? tone.writes ?? 'text-warn' : 'text-muted'} />
        <Row label="History snapshots" tip="Average since the service started; snapshots are written in bursts to TimescaleDB." sub={`${num0(m.persistence_worker?.snapshots_written ?? 0)} total`} value={snapPerMin === null ? DASH : `${num0(snapPerMin)}/min`} />
      </div>
    </Panel>
  );
}

/** A Bates job row: BTC sits in the spark column (right-aligned), ETH on the value edge. */
function JobRow({ label, tip, a, b, tones }: { label: string; tip?: string; a: string; b: string; tones?: [string?, string?] }) {
  return <Row label={label} tip={tip} value={b} tone={tones?.[1]} trend={<span className={cx('num text-[13px] whitespace-nowrap', tones?.[0] ?? 'text-fg')}>{a}</span>} />;
}

function jobOf(model: ReturnType<typeof useModel>, now: number) {
  const d = model.data;
  const age = model.fittedAt ? now - model.fittedAt.getTime() : null;
  const ms = d?.duration_ms;
  return {
    age: age === null ? DASH : ago(age),
    stale: age !== null && age > FIT_STALE_MS,
    ms: typeof ms === 'number' ? `${num0(ms)} ms` : DASH,
    budget: typeof ms === 'number' ? `${num0((ms / FIT_BUDGET_MS) * 100)}%` : DASH,
    over: typeof ms === 'number' && ms > FIT_BUDGET_MS * 0.8,
    n: typeof d?.n === 'number' ? num0(d.n) : DASH,
    last: model.error ?? 'OK',
    failed: !!model.error,
  };
}

function RuntimePanel({ m, h, now }: { m: Metrics; h: Sample[]; now: number }) {
  const rt = m.go_runtime;
  const btc = jobOf(useModel('BTC'), now);
  const eth = jobOf(useModel('ETH'), now);
  const heapIdle = rt.heap_idle;
  return (
    <Panel title="Runtime and jobs" actions={<GuideLink anchor="bates" label="The Bates calibration" />} className="md:col-span-2 xl:col-span-1">
      <div className={GRID}>
        <Group title="Go runtime" />
        <Row label="Last GC pause" tip="Stop-the-world pause of the most recent garbage collection." sub={`${num0(rt.num_gc)} runs`} value={`${num1(rt.gc_pause_ms)} ms`} />
        <Row label="GC CPU share" tip="Share of the process's CPU time spent in garbage collection since start." value={rt.gc_cpu_fraction === undefined ? DASH : `${(rt.gc_cpu_fraction * 100).toFixed(3)}%`} />
        <Row label="Heap in use" tip="Memory the Go heap is using; 'held' adds idle spans not yet returned to the OS." sub={heapIdle === undefined ? undefined : `${bytes(rt.heap_inuse + heapIdle)} held`} value={bytes(rt.heap_inuse)} />
        <Row label="Allocation rate" value={`${num1(rt.alloc_rate_mb_sec)} MB/s`} trend={<Trend values={series(h, (x) => x.go_runtime.alloc_rate_mb_sec)} fmt={(v) => `${num1(v)} MB/s`} label="Allocation rate" />} />
        <Row label="Goroutines" value={num0(rt.num_goroutine)} tone={rt.num_goroutine > GOROUTINES.watch ? 'text-warn' : undefined} trend={<Trend values={series(h, (x) => x.go_runtime.num_goroutine)} fmt={num0} label="Goroutines" />} />
        <Group title="Bates calibration" note="about every 15 seconds" />
        <div className="h-[20px]" />
        <div className="flex h-[20px] items-center justify-end text-[11px] text-muted">BTC</div>
        <div className="flex h-[20px] items-center justify-end text-[11px] text-muted">ETH</div>
        <JobRow label="Wall time" tip="Duration of the last calibration." a={btc.ms} b={eth.ms} tones={[btc.over ? 'text-warn' : undefined, eth.over ? 'text-warn' : undefined]} />
        <JobRow label="Of 3 s budget" tip="The service gives each calibration 3 seconds; amber above 80%." a={btc.budget} b={eth.budget} tones={[btc.over ? 'text-warn' : undefined, eth.over ? 'text-warn' : undefined]} />
        <JobRow label="Points" tip="Option quotes used in the last calibration." a={btc.n} b={eth.n} />
        <JobRow label="Since last fit" tip="Time since the last calibration finished; amber over 10 minutes." a={btc.age} b={eth.age} tones={[btc.stale ? 'text-warn' : undefined, eth.stale ? 'text-warn' : undefined]} />
        <JobRow label="Last fetch" tip="Whether the model endpoint answered on the last poll (HTTP 503 before the first fit)." a={btc.last} b={eth.last} tones={[btc.failed ? 'text-warn' : 'text-muted', eth.failed ? 'text-warn' : 'text-muted']} />
      </div>
    </Panel>
  );
}

export default function SystemPage() {
  useDocumentTitle('System');
  const { metrics: m, history: h, error, fetchedAt, loading, reload } = useMetrics();
  const live = useLive();
  const now = useNow();
  const btc = useModel('BTC');
  const eth = useModel('ETH');
  const health = assessHealth({
    now,
    metrics: m,
    history: h,
    fetchError: error,
    fetchedAt,
    tab: { status: live.status, gaps: live.gaps },
    fits: [
      { u: 'BTC', fittedAt: btc.fittedAt?.getTime() ?? null, hasData: !!btc.data, error: btc.error },
      { u: 'ETH', fittedAt: eth.fittedAt?.getTime() ?? null, hasData: !!eth.data, error: eth.error },
    ],
  });
  const since = fetchedAt ? Math.max(0, Math.round((now - fetchedAt) / 1000)) : null;

  const header = (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-1.5 pt-1">
      <div className="min-w-0">
        <h1 className="text-[16px] font-semibold">System</h1>
        <p className="text-[12px] text-muted">Deribit → Go service → Redis → WebSocket · read every 5 s, trends since this page opened</p>
      </div>
      <div className="ml-auto flex items-center gap-3 text-[12px] text-muted">
        {m && (
          <span>
            Server up for <span className="num text-fg">{duration(m.uptime_seconds)}</span>
          </span>
        )}
        <span>Updated {since === null ? '—' : since < 2 ? 'just now' : `${since}s ago`}</span>
        <Button size="sm" onClick={reload} disabled={loading}>
          Refresh
        </Button>
      </div>
    </div>
  );
  const summary = <HealthSummary health={health} onRetry={reload} retrying={loading} />;

  if (!m) {
    return (
      <div className="h-full overflow-auto">
        <div className="flex min-h-full flex-col gap-1.5 p-1.5">
          {header}
          {summary}
          {error ? (
            <Empty title="Diagnostics unavailable">
              <span className="block">/api/metrics did not answer.</span>
            </Empty>
          ) : (
            <SkeletonRows rows={12} />
          )}
        </div>
      </div>
    );
  }

  const redisCheck = health.supporting.find((c) => c.id === 'redis');

  return (
    <div className="h-full overflow-auto">
      <div className="flex min-h-full flex-col gap-1.5 p-1.5">
        {header}
        {summary}

        <div className="grid grid-cols-1 gap-1.5 md:grid-cols-2 xl:grid-cols-3">
          <LatencyPanel m={m} h={h} live={live} tick={h.length ? h[h.length - 1].at : 0} />
          <ThroughputPanel m={m} h={h} />
          <ReliabilityPanel m={m} h={h} live={live} tone={{ redis: redisCheck && countToneOf(redisCheck.tier), writes: countToneOf(tierOf(health, 'writes')) }} />
          <RuntimePanel m={m} h={h} now={now} />
        </div>
      </div>
    </div>
  );
}
