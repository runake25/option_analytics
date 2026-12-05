/* Self-check for the System health tiers. Run from web/:
 *   npx esbuild src/features/system/health.check.ts --bundle --platform=node --outfile=/tmp/syscheck.js && node /tmp/syscheck.js
 */
import { assessHealth, overallTier, type Check, type HealthInput } from './health';
import type { Metrics, Sample } from './metrics';

let failures = 0;
let passes = 0;
function ok(cond: unknown, msg: string): void {
  if (cond) passes++;
  else {
    failures++;
    console.log(`FAIL  ${msg}`);
  }
}

const NOW = 1_800_000_000_000;

/** A healthy reading at `uptime` seconds; counters grow with uptime like the live service. */
function reading(uptime: number, patch: (m: Metrics) => void = () => {}): Metrics {
  const m: Metrics = {
    go_runtime: { num_goroutine: 26, gc_pause_ms: 0.08, num_gc: 8000, heap_alloc: 2.7e7, heap_inuse: 3e7, alloc_rate_mb_sec: 1.6, gc_cpu_fraction: 0.0002 },
    latency: { p50_us: 78, p95_us: 746, p99_us: 1379, count: 10000, throughput_per_sec: 1800 },
    data_freshness: { p50_us: 41000, p95_us: 47000, p99_us: 54000, count: 5000 },
    persistence_worker: { snapshots_written: uptime * 16, errors_count: 0 },
    pipeline: {
      clients: 3,
      feed: { connected: true, channels: 2200, shards: 4, messages: uptime * 1800, reconnects: 3, tracked: 2200, priced: 2200, data_age_seconds: 0.4 },
      publisher: { interval_ms: 100, batches: uptime * 10, last_seq: uptime * 10, options_sent: uptime * 1800, bytes_published: uptime * 150000, redis_fallbacks: 12, redis_configured: true },
    },
    uptime_seconds: uptime,
  };
  patch(m);
  return m;
}

/** Readings every 5 s over a minute, the last one fetched `lastAgoMs` before NOW. */
function hist(patchLast: (m: Metrics) => void = () => {}, patchAll: (m: Metrics, k: number) => void = () => {}): Sample[] {
  const out: Sample[] = [];
  for (let k = 0; k < 12; k++) {
    const m = reading(50_000 + k * 5, (x) => patchAll(x, k));
    if (k === 11) patchLast(m);
    out.push({ at: NOW - 1000 - (11 - k) * 5000, m });
  }
  return out;
}

const FITS = [
  { u: 'BTC', fittedAt: NOW - 20_000, hasData: true, error: null },
  { u: 'ETH', fittedAt: NOW - 20_000, hasData: true, error: null },
];

function input(h: Sample[], over: Partial<HealthInput> = {}): HealthInput {
  return { now: NOW, metrics: h.length ? h[h.length - 1].m : null, history: h, fetchError: null, fetchedAt: h.length ? h[h.length - 1].at : null, tab: { status: 'live', gaps: 0 }, fits: FITS, ...over };
}
const find = (cs: Check[], id: string) => cs.find((c) => c.id === id);
const every = (r: ReturnType<typeof assessHealth>) => [...r.critical, ...r.supporting];

// 1. all healthy
{
  const r = assessHealth(input(hist()));
  ok(r.tier === 'ok', `all healthy -> ok (got ${r.tier}: ${every(r).filter((c) => c.tier !== 'ok').map((c) => c.id + '=' + c.tier).join(',')})`);
  ok(/Live data is flowing: 0\.4 s old, all 2,200 contracts priced/.test(r.sentence), `healthy sentence: ${r.sentence}`);
  ok(r.counts.ok === 12, `12 healthy checks (got ${r.counts.ok})`);
  ok(find(r.supporting, 'redis')?.tier === 'ok', 'historical Redis fallbacks alone stay healthy');
}

// 2. one critical Down while everything else healthy -> Down (never averaged away)
{
  const r = assessHealth(input(hist((m) => (m.pipeline!.feed.connected = false))));
  ok(r.tier === 'down', `stream disconnected -> down (got ${r.tier})`);
  ok(r.critical[0].id === 'stream', 'failing check listed first');
  ok(/disconnected/.test(r.sentence), `down sentence names the cause: ${r.sentence}`);
  const age = assessHealth(input(hist((m) => (m.pipeline!.feed.data_age_seconds = 45))));
  ok(age.tier === 'down', `data age 45 s -> down (got ${age.tier})`);
  // Data-age bands for a stream that normally delivers within a second: ok < 2 s, watch < 5 s, degraded < 30 s, down from 30 s.
  const tierAt = (s: number) => assessHealth(input(hist((m) => (m.pipeline!.feed.data_age_seconds = s)))).tier;
  ok(tierAt(1.9) === 'ok', `data age 1.9 s -> ok (got ${tierAt(1.9)})`);
  ok(tierAt(2) === 'watch', `data age 2 s -> watch (got ${tierAt(2)})`);
  ok(tierAt(4.9) === 'watch', `data age 4.9 s -> watch (got ${tierAt(4.9)})`);
  ok(tierAt(5) === 'degraded', `data age 5 s -> degraded (got ${tierAt(5)})`);
  ok(tierAt(29.9) === 'degraded', `data age 29.9 s -> degraded (got ${tierAt(29.9)})`);
  ok(tierAt(30) === 'down', `data age 30 s -> down (got ${tierAt(30)})`);
  const offline = assessHealth(input(hist(), { tab: { status: 'offline', gaps: 0 } }));
  ok(offline.tier === 'down', `tab offline -> down (got ${offline.tier})`);
  const polling = assessHealth(input(hist(), { tab: { status: 'polling', gaps: 0 } }));
  ok(polling.tier === 'degraded', `tab polling -> degraded (got ${polling.tier})`);
  const none = assessHealth(input(hist((m) => (m.pipeline!.feed.priced = 0))));
  ok(none.tier === 'down', `no contracts priced -> down (got ${none.tier})`);
  // Publisher stall: batches frozen over the last readings while feed messages keep growing.
  const stall = assessHealth(input(hist(() => {}, (m, k) => k >= 9 && (m.pipeline!.publisher.batches = 500_450))));
  ok(stall.tier === 'down' && find(stall.critical, 'publisher')?.tier === 'down', `publisher stalled -> down (got ${stall.tier})`);
  // Down beats a pile of supporting problems, and supporting problems do not soften it.
  const mixed = assessHealth(
    input(
      hist((m) => {
        m.pipeline!.feed.connected = false;
        m.go_runtime.num_goroutine = 5000;
      }),
    ),
  );
  ok(mixed.tier === 'down', 'critical down + supporting degraded -> down');
}

// 3. non-critical only -> Watch / Degraded, never Down
{
  const fb = assessHealth(input(hist(() => {}, (m, k) => (m.pipeline!.publisher.redis_fallbacks = 12 + (k >= 10 ? 2 : 0)))));
  ok(fb.tier === 'watch' && find(fb.supporting, 'redis')?.tier === 'watch', `a few new Redis fallbacks -> watch (got ${fb.tier})`);
  ok(/^Live data is flowing \(/.test(fb.sentence) && /Redis/.test(fb.sentence), `watch sentence: ${fb.sentence}`);
  const fbMany = assessHealth(input(hist(() => {}, (m, k) => (m.pipeline!.publisher.redis_fallbacks = 12 + k * 6))));
  ok(fbMany.tier === 'degraded', `Redis fallbacks on most batches -> degraded (got ${fbMany.tier})`);
  const writes = assessHealth(input(hist(() => {}, (m, k) => (m.persistence_worker!.errors_count = k))));
  ok(writes.tier === 'degraded', `new history write errors -> degraded (got ${writes.tier})`);
  const oldWrites = assessHealth(input(hist(() => {}, (m) => (m.persistence_worker!.errors_count = 4))));
  ok(oldWrites.tier === 'ok' && find(oldWrites.supporting, 'writes')?.tier === 'ok', `only earlier history write errors -> healthy, like Redis (got ${oldWrites.tier})`);
  const oneOld = assessHealth(input(hist().slice(-1).map((x) => ({ ...x, m: { ...x.m, persistence_worker: { snapshots_written: 1, errors_count: 4 } } }))));
  ok(find(oneOld.supporting, 'writes')?.tier === 'ok', `single reading, 4 errors in ~833 attempts -> healthy (got ${find(oneOld.supporting, 'writes')?.tier})`);
  const oneBad = assessHealth(input(hist().slice(-1).map((x) => ({ ...x, m: { ...x.m, persistence_worker: { snapshots_written: 1, errors_count: 40 } } }))));
  ok(find(oneBad.supporting, 'writes')?.tier === 'watch', `single reading, 40 errors in ~833 attempts -> watch (got ${find(oneBad.supporting, 'writes')?.tier})`);
  const slow = assessHealth(input(hist((m) => (m.latency.p99_us = 400_000))));
  ok(slow.tier === 'degraded', `p99 handling 400 ms -> degraded (got ${slow.tier})`);
  // Handling is judged against the 100 ms publish tick: 5% = 5 ms, 25% = 25 ms.
  const handlingAt = (us: number) => find(assessHealth(input(hist((m) => (m.latency.p99_us = us)))).supporting, 'handling')?.tier;
  ok(handlingAt(4_900) === 'ok' && handlingAt(5_000) === 'watch' && handlingAt(25_000) === 'degraded', 'handling bands scale with the 100 ms tick');
  const gc = assessHealth(input(hist((m) => (m.go_runtime.gc_cpu_fraction = 0.07))));
  ok(gc.tier === 'watch', `GC 7% -> watch (got ${gc.tier})`);
  const stale = assessHealth(input(hist(), { fits: [{ ...FITS[0], fittedAt: NOW - 20 * 60_000 }, FITS[1]] }));
  ok(stale.tier === 'watch', `stale fit -> watch (got ${stale.tier})`);
  // A supporting check that somehow reads Down is capped at Degraded.
  const capped = overallTier([{ id: 'redis', label: 'Redis', critical: false, tier: 'down', value: '', rule: '', about: '' }]);
  ok(capped === 'degraded', `supporting down is capped at degraded (got ${capped})`);
}

// 3b. feed status contract: shards replaces the REST poll fields; older servers omit shards
{
  const r = assessHealth(input(hist()));
  ok(/4 connections, 2,200 channels/.test(find(r.critical, 'stream')?.note ?? ''), `stream note counts connections: ${find(r.critical, 'stream')?.note}`);
  const old = assessHealth(input(hist((m) => delete m.pipeline!.feed.shards)));
  ok(old.tier === 'ok' && !/connection/.test(find(old.critical, 'stream')?.note ?? ''), 'a server without shards still reads healthy');
}

// 4. unknown / loading
{
  const r = assessHealth(input([], { tab: { status: 'connecting', gaps: 0 }, fits: [] }));
  ok(r.tier === 'unknown', `first load -> unknown (got ${r.tier})`);
  ok(r.sentence === 'Waiting for the first metrics reading.', `loading sentence: ${r.sentence}`);
  ok(every(r).every((c) => c.tier === 'unknown' || c.id === 'tab'), 'server checks unknown before the first reading');
  const one = assessHealth(input(hist().slice(-1)));
  ok(one.tier === 'ok', `a single healthy reading -> ok (got ${one.tier})`);
  const partial = assessHealth(input(hist((m) => delete m.pipeline)));
  ok(partial.tier === 'unknown', `pipeline missing from the payload -> unknown (got ${partial.tier})`);
  const down = assessHealth(input(hist((m) => delete m.pipeline), { tab: { status: 'offline', gaps: 0 } }));
  ok(down.tier === 'down', 'unknown checks never mask a critical down');
}

// 5. metrics fetch failure
{
  const first = assessHealth(input([], { fetchError: 'The server answered HTTP 500.', fits: [] }));
  ok(first.tier === 'down', `fetch failing with no reading -> down (got ${first.tier})`);
  ok(first.critical[0].id === 'metrics', 'metrics check listed first');
  ok(/metrics endpoint/.test(first.sentence), `fetch-failure sentence: ${first.sentence}`);
  const h = hist();
  const once = assessHealth(input(h, { fetchError: 'HTTP 500', fetchedAt: NOW - 8000 }));
  ok(once.tier === 'degraded', `one failed refresh, reading 8 s old -> degraded (got ${once.tier})`);
  const long = assessHealth(input(h, { fetchError: 'HTTP 500', fetchedAt: NOW - 45_000 }));
  ok(long.tier === 'down', `failing for 45 s -> down (got ${long.tier})`);
  ok(find(long.critical, 'stream')?.tier === 'unknown', 'server checks become unknown when the reading is too old');
  const slow = assessHealth(input(h, { fetchedAt: NOW - 22_000 }));
  ok(slow.tier === 'watch', `no error but reading 22 s old -> watch (got ${slow.tier})`);
}

// 6. exchange-to-store bands: Deribit's own publish delay (~1.2 s at the 95th, measured) is healthy
{
  const at = (p95: number) => find(assessHealth(input(hist((m) => { m.data_freshness = { p50_us: 500_000, p95_us: p95, p99_us: p95, count: 5000 }; }))).supporting, 'freshness')?.tier;
  ok(at(1_200_000) === 'ok', `measured live p95 1.2 s -> ok (got ${at(1_200_000)})`);
  ok(at(2_999_000) === 'ok', `p95 just under 3 s -> ok (got ${at(2_999_000)})`);
  ok(at(3_000_000) === 'watch', `p95 3 s -> watch (got ${at(3_000_000)})`);
  ok(at(10_000_000) === 'degraded', `p95 10 s -> degraded (got ${at(10_000_000)})`);
}

console.log(`${passes} passed, ${failures} failed`);
if (failures) throw new Error(`${failures} check(s) failed`);
