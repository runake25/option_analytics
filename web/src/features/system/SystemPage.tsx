import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLive } from '../../data/hooks';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { useModel } from '../../lib/useModel';
import { useNow } from '../../lib/useNow';
import { GuideLink } from '../guide/GuideLink';
import { SectionHead, Term } from '../../ui/data';
import { Button, Empty, Panel, SkeletonRows } from '../../ui/primitives';
import { cx } from '../../ui/util';
import { bytes, duration, micros, num0, num1, rateSeries, series, useMetrics, type Metrics, type Point, type Sample } from './metrics';
import { Bars } from './Bars';
import { assessHealth, FIT_STALE_MS, GOROUTINES, tierOf, type Tier } from './health';
import { HealthSummary } from './HealthSummary';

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
 * Rows of the three lower panels share one grid: label (muted detail line under it), a fixed bar-chart column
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

function Trend({ points, fmt, label }: { points: Point[]; fmt: (v: number) => string; label: string }) {
  return <Bars points={points} fmt={fmt} label={label} className="h-[22px] w-full" />;
}

/** Sub-head spanning the grid, one style for every group. */
function Group({ title, note }: { title: string; note?: string }) {
  return <SectionHead title={title} note={note} className="col-span-full pt-0.5" />;
}

/** Fallbacks seen while this page has watched (the server's counter is cumulative since start). */
/** Change of a cumulative counter over the readings this page has seen, for the "+N in M min" line. */
function watchedWindow(h: Sample[], counter: (m: Metrics) => number | undefined) {
  const seen = series(h, counter).map((p) => p.v);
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
 * clock minus that. Samples are kept while this page is open (the last 600), and the 95th is charted once per poll.
 * It includes any clock offset between this machine and the server.
 */
function usePublishDelay(updatedAt: number | null, tick: number) {
  const buf = useRef<number[]>([]);
  const [trend, setTrend] = useState<Point[]>([]);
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
    setTrend((x) => [...x, { at: tick, v: quantile(s, 0.95) }].slice(-120));
  }, [tick]);
  const s = [...buf.current].sort((a, b) => a - b);
  const dist: Dist | null = s.length >= 5 ? { p50: quantile(s, 0.5), p95: quantile(s, 0.95), p99: quantile(s, 0.99), p999: quantile(s, 0.999), max: s[s.length - 1], n: s.length } : null;
  return { dist, trend };
}

const PCTS = [
  ['Median', 'p50'],
  ['95th', 'p95'],
  ['99th', 'p99'],
  ['99.9th', 'p999'],
  ['Max', 'max'],
] as const;

/*
 * One grid for the header and every stage. On a phone a stage stacks: its name, its bars across the full width, then
 * the five percentiles in equal columns, each with its own caption. From md up it is one table-like row.
 */
const LAT = 'grid grid-cols-5 gap-x-2 px-3 md:grid-cols-[minmax(140px,1.3fr)_repeat(6,minmax(56px,auto))_minmax(120px,2fr)] md:items-center md:gap-x-3';

function StageRow({ label, tip, d, trend }: { label: string; tip: string; d: Dist | null; trend: Point[] }) {
  return (
    <div className={cx(LAT, 'border-t border-line/60 py-2 md:min-h-8 md:py-1')}>
      <div className="col-span-5 flex items-baseline justify-between gap-2 text-[12px] text-muted md:col-span-1">
        <Term tip={tip}>{label}</Term>
        <span className="num text-[11px] text-faint md:hidden">{d ? `${num0(d.n)} samples` : ''}</span>
      </div>
      <Bars points={trend} fmt={micros} label={`${label}, 95th percentile`} className="col-span-5 my-2 h-9 md:order-last md:col-span-1 md:my-0 md:h-[22px]" />
      {PCTS.map(([caption, k]) => {
        const v = d?.[k];
        return (
          <div key={k} className="min-w-0 text-right">
            <div className="text-[10px] text-faint md:hidden">{caption}</div>
            <div className="num text-[12px] whitespace-nowrap md:text-[13px]">{v === undefined || v <= 0 ? <span className="text-faint">{DASH}</span> : micros(v)}</div>
          </div>
        );
      })}
      <div className="num hidden text-right text-[13px] text-muted md:block">{d ? num0(d.n) : DASH}</div>
    </div>
  );
}

function LatencyPanel({ m, h, live, tick }: { m: Metrics; h: Sample[]; live: ReturnType<typeof useLive>; tick: number }) {
  const l = m.latency;
  const f = m.data_freshness as Metrics['data_freshness'] & { p999_us?: number; max_us?: number };
  const pub = usePublishDelay(live.updatedAt, tick);
  return (
    <Panel title="Latency" actions={<span className="text-[11px] text-muted">exchange → store → publish → this tab; bars are the 95th, every 5 s</span>} className="md:col-span-2 xl:col-span-3">
      <div className={cx(LAT, 'hidden py-1 text-[11px] text-muted md:grid')}>
        <span>Stage</span>
        {PCTS.map(([caption]) => (
          <span key={caption} className="text-right">
            {caption}
          </span>
        ))}
        <span className="text-right">Samples</span>
        <span>95th, every 5 s</span>
      </div>
      <StageRow
        label="Exchange to store"
        tip="From the exchange's timestamp on a quote to the update landing in the service, over its last 5,000 updates."
        d={{ p50: f.p50_us, p95: f.p95_us, p99: f.p99_us, p999: f.p999_us, max: f.max_us, n: f.count }}
        trend={series(h, (x) => x.data_freshness.p95_us)}
      />
      <StageRow
        label="Stream handling"
        tip="The service's own time to process one stream update, over its last 10,000 updates."
        d={{ p50: l.p50_us, p95: l.p95_us, p99: l.p99_us, p999: l.p999_us, max: l.max_us, n: l.count }}
        trend={series(h, (x) => x.latency.p95_us)}
      />
      <StageRow
        label="Publish to this tab"
        tip="This browser's clock minus the server's publish time on each live message, measured here while this page is open. It includes any clock offset between this machine and the server, so read it as an upper bound."
        d={pub.dist}
        trend={pub.trend}
      />
    </Panel>
  );
}

function ThroughputPanel({ m, h }: { m: Metrics; h: Sample[] }) {
  const feed = m.pipeline?.feed;
  const pub = m.pipeline?.publisher;
  const rate = (xs: Point[]) => (xs.length ? xs[xs.length - 1].v : null);
  const fmtRate = (v: number) => `${num1(v)}/s`;
  const fmtBytes = (v: number) => `${bytes(v)}/s`;
  const msg = rateSeries(h, (x) => x.pipeline?.feed.messages);
  const batches = rateSeries(h, (x) => x.pipeline?.publisher.batches);
  const kb = rateSeries(h, (x) => x.pipeline?.publisher.bytes_published);
  const handled = series(h, (x) => x.latency.throughput_per_sec);
  const show = (v: number | null, f: (v: number) => string) => (v === null ? DASH : f(v));
  const perBatch = pub && pub.batches ? pub.options_sent / pub.batches : 0;
  return (
    <Panel title="Throughput" actions={<span className="text-[11px] text-muted">now, with a bar every 5 s</span>}>
      <div className={GRID}>
        <Row label="Messages in" tip="Deribit stream messages received by the service." sub={`${num0(feed?.messages ?? 0)} total`} value={show(rate(msg), fmtRate)} trend={<Trend points={msg} fmt={fmtRate} label="Messages in" />} />
        <Row label="Updates handled" tip="Updates the service processes per second, as measured by its latency window." value={`${num1(m.latency.throughput_per_sec)}/s`} trend={<Trend points={handled} fmt={fmtRate} label="Updates handled" />} />
        <Row label="Batches out" tip="The publisher sends one batched diff per tick." sub={`${num0(pub?.batches ?? 0)} total`} value={show(rate(batches), fmtRate)} trend={<Trend points={batches} fmt={fmtRate} label="Batches out" />} />
        <Row label="Published" tip="Bytes of batch payload per second, before compression." sub={`${bytes(pub?.bytes_published ?? 0)} total`} value={show(rate(kb), fmtBytes)} trend={<Trend points={kb} fmt={fmtBytes} label="Published" />} />
        <Row label="Browsers connected" tip="Open WebSocket connections to the service." value={num0(m.pipeline?.clients ?? 0)} />
        <Row label="Channels" tip="Deribit stream channels the service is subscribed to." value={num0(feed?.channels ?? 0)} />
        <Row label="Options per batch" tip="Average changed contracts per batch since the service started." value={num1(perBatch)} />
      </div>
    </Panel>
  );
}

function ReliabilityPanel({ m, h, live, tone }: { m: Metrics; h: Sample[]; live: ReturnType<typeof useLive>; tone: { writes?: string } }) {
  const feed = m.pipeline?.feed;
  const writes = watchedWindow(h, (x) => x.persistence_worker?.errors_count);
  const errors = m.persistence_worker?.errors_count ?? 0;
  const snapPerMin = m.uptime_seconds > 0 ? ((m.persistence_worker?.snapshots_written ?? 0) / m.uptime_seconds) * 60 : null;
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
          label="Stream connections"
          tip="Deribit WebSocket connections the service holds open. Every option streams from its own ticker (quotes, sizes, mark, IV, open interest, volume) and the tickers are spread across these connections."
          value={feed?.shards === undefined ? DASH : num0(feed.shards)}
        />
        <Group title="History" />
        <Row label="History write errors" tip="Failed once-a-minute history writes since the service started. Only ones while this page watches raise the health tier." sub={watchedSub(writes)} value={num0(errors)} tone={errors > 0 ? tone.writes ?? 'text-warn' : 'text-muted'} />
        <Row label="History snapshots" tip="Average since the service started; snapshots are written in bursts to TimescaleDB." sub={`${num0(m.persistence_worker?.snapshots_written ?? 0)} total`} value={snapPerMin === null ? DASH : `${num0(snapPerMin)}/min`} />
      </div>
    </Panel>
  );
}

/** A Bates job row: BTC sits in the bar-chart column (right-aligned), ETH on the value edge. */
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
        <Row label="Allocation rate" value={`${num1(rt.alloc_rate_mb_sec)} MB/s`} trend={<Trend points={series(h, (x) => x.go_runtime.alloc_rate_mb_sec)} fmt={(v) => `${num1(v)} MB/s`} label="Allocation rate" />} />
        <Row label="Goroutines" value={num0(rt.num_goroutine)} tone={rt.num_goroutine > GOROUTINES.watch ? 'text-warn' : undefined} trend={<Trend points={series(h, (x) => x.go_runtime.num_goroutine)} fmt={num0} label="Goroutines" />} />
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
        <p className="text-[12px] text-muted">Deribit → Go service → WebSocket · read every 5 s, trends since this page opened</p>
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

  return (
    <div className="h-full overflow-auto">
      <div className="flex min-h-full flex-col gap-1.5 p-1.5">
        {header}
        {summary}

        <div className="grid grid-cols-1 gap-1.5 md:grid-cols-2 xl:grid-cols-3">
          <LatencyPanel m={m} h={h} live={live} tick={h.length ? h[h.length - 1].at : 0} />
          <ThroughputPanel m={m} h={h} />
          <ReliabilityPanel m={m} h={h} live={live} tone={{ writes: countToneOf(tierOf(health, 'writes')) }} />
          <RuntimePanel m={m} h={h} now={now} />
        </div>
      </div>
    </div>
  );
}
