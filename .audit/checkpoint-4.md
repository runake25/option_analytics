# Check-in 4: the whole solution, re-evaluated

Goal: a live BTC/ETH options analytics service that is correct against the exchange, measured rather than asserted,
and recovers by itself from every failure it can see. Written for a Python-track / data-and-reliability SWE
application (Jane Street, Citadel, Jump): the depth is in data correctness, measurement and failure handling, not in
microsecond latency.

## 1. What the system is, in one paragraph

Deribit publishes ~2,200 BTC and ETH options. The Go backend holds one in-memory book of all of them, fed by two
streams per option (`ticker.{inst}.100ms` for mark, IV, forward, OI, volume; `quote.{inst}` for the real-time best
bid/ask) over 4 sharded WebSocket connections. Each update re-derives Black-76 Greeks and bid/ask IV against the forward
that arrived with it, so every field of an option is from one instant. A publisher sends only what changed to browsers,
as soon as it changes (25 ms floor), with a sequence number and epoch so a client can prove it has missed nothing.
A Bates model (Heston + Merton jumps, COS pricing) is refit every 15 s; SVI smiles are fit per expiry in the browser.
TimescaleDB keeps minute history with continuous aggregates.

## 2. Performance, measured

Method: the old production build and the new build ran on the same server at the same time, each watched by an
independent probe (`tools/feedbench`) that subscribes to Deribit's own `quote` channel as ground truth and compares, every
50 ms, the bid/ask the dashboard shows with the bid/ask Deribit has. Five paired 60 s runs. Paired, because market
activity alone moved the old build's error from 18% to 68% between runs; sequential before/after would have compared
markets, not code.

| | Before | After | Factor |
|---|---|---|---|
| Time a displayed bid/ask is wrong | 26.3% (18–68%) | 0.26% (0.14–0.91%) | ~100x (75–127x per pair) |
| Delay until a quote change is shown, p50 | 3.6–5.6 s | 19–23 ms | ~200x |
| Delay, p90 | 7.4–10.2 s | 36–40 ms | ~200x |
| Quote changes never shown | 40–71% | 0–0.3% | |
| Options covered | 1,138 | 2,182 | all of them |
| Backend CPU | 5% of a core | 35–51% of a core (of 4) | the price |

What limits the new number: the remaining ~20 ms is Deribit→server transit both sides share, plus at most one 25 ms
publish floor. The wrong-time residue (0.26%) is mostly the instant between a true change and its arrival. Deribit's own
timestamps run 0.1–1.4 s behind arrival (measured per channel), so "exchange to store" is reported against Deribit's
publish delay, not ours.

Where the CPU goes (30 s pprof, live): feed 49% (JSON decode 26%, permessage-deflate 12%), Bates calibration 38%,
publisher 6%. Headroom is large; the cheapest further cut is a single-pass decoder in the feed.

Remaining bottleneck: the browser. One React commit of the chain costs ~15 ms; at 20+ batches/s that is a third of a
laptop's main thread. Row memoisation is in progress.

## 3. Failure model: what happens, what recovers it, how we know

Principle: every dependency failure is either survived automatically or reported truthfully, never silently served as
fresh. Liveness (`/health`) answers "can this process serve?"; readiness (`/health/ready`) answers "is the data fresh?".
Conflating them is how a working service gets killed by its own healthcheck (measured in the old study: a Redis stall
turned `/health` red for 23 s while every client was being served).

| Failure | What users see | Recovery mechanism | Time to recover |
|---|---|---|---|
| One Deribit connection drops | ~1/4 of options pause | That shard alone reconnects (backoff 1 s → 60 s cap, reset after a healthy minute) and resubscribes; the ticker resends full state on subscribe | ~1–2 s (tested with a fake Deribit) |
| Deribit connection open but silent | Nothing, after the fix | A shard with no market data for 5 s is declared dead and reconnected; heartbeats do not count as data | 5 s, was 45 s |
| Deribit down at backend start | Site up, chain empty, readiness 503 | One listing attempt, then retries forever with capped backoff while HTTP serves | one backoff step after Deribit returns |
| Deribit fully down | Last values stay, labelled with their age; status bar and System page go Stale → Down; `/health/ready` 503 after 30 s | Every shard retries forever with capped backoff; first ticker after recovery refreshes each option | One backoff step after Deribit returns |
| New strikes / expiries roll | Nothing | Only the shard whose channel list changed reconnects (was: all four) | per shard |
| Ticker and quote disagree / arrive out of order across connections | Nothing | The store keeps the quote with the newest exchange timestamp, never the latest arrival | n/a |
| Malformed or degenerate data (NaN, zero forward, bad names) | Nothing | Rejected at the boundary (parser, store, API); 70 audit findings each pinned by a test | n/a |
| Backend process crashes or restarts | Brief disconnect | Docker restarts it; browsers reconnect, detect the new epoch, take a fresh snapshot; HTTP polling every 5 s while the socket is down | seconds |
| Slow or stalled browser | Only that browser | Bounded per-client queue (drop oldest), the client sees a sequence gap and asks for a snapshot; ping timeout cuts dead clients | no effect on others |
| TimescaleDB down (at boot or later) | History charts unavailable; live data unaffected; startup never waits | The pool connects lazily and reconnects by itself; persistence counts errors and keeps going | as soon as the DB answers, no restart |
| Redis | Not applicable | Removed (see below) | |

Fixed during this check-in (each with a test):
- Deribit down when the backend *starts*: it used to retry ~90 s, exit, and crash-loop under Docker with nothing
  served. Now it serves at once, readiness reports the outage, and the feed retries the listing forever (85d3321).
- Reconnect herd: browser backoff had no jitter, so 100 clients returned inside one 15 ms band after a restart (old
  study). Each delay is now drawn from half to all of its step (44a29d0).
- Silent stall: 45 s to detect, heartbeats counted as liveness. Now 5 s, market data only (f7f4d23).
- Database down at boot: history was disabled until the next restart. The pool is now always created and reconnects
  on its own; the retry wrapper that delayed startup was deleted (6376d84).
- Expiry-morning false alarm: Deribit marks deep OTM options at exactly 0 before settlement (48 on 5 Dec). The store
  used `mark > 0` as its "has data" sentinel, so it dropped those tickers whole and the System page went to Watch.
  Each entry now records whether a mark arrived (bc403c8).

Known gaps, stated rather than hidden:
- One host. If the VPS dies, the site is down. There is no off-box database backup job yet.
- The failure-injection study is being re-run on the new pipeline (`tools/chaos`); until it lands, the recovery
  times above for full outage and restart are from the design and unit tests, not a live run.

## 4. Why Redis was removed

Redis was in the live path for four jobs. With one backend process, measurements showed none of them helped:
- Pub/sub: the only publisher and the only subscriber were the same process. The hop added a second drop point and a
  re-decode of every batch, and production ran the path tests did not cover.
- Warm restart: the copy loaded from Redis was overwritten by the blocking REST snapshot before HTTP opened.
- History cache: hit and miss latency were the same within noise (1.23–1.27 s from a remote client).
- When it failed: frozen Redis delayed every batch by ~1.6 s (timeouts before fallback) and failed liveness for 23 s.

So the answer to "what if Redis fails?" is that the failure mode no longer exists, and that is the better engineering
outcome than a fallback for it. If the service ever needs several backends, the source is public market data: each
replica subscribes to Deribit itself and needs no shared bus. A bus would only be justified for state that is not
reproducible from the source, and then it needs replay (a log, not fire-and-forget pub/sub), because a subscriber that
misses a message must be able to catch up.

## 5. Correctness, beyond "it runs"

- Ground truth: `tools/feedbench` compares what users see with the exchange, continuously, instead of trusting internal
  timers.
- Audits: four seams (pricing, API/history, web maths, MCP), 70 findings, each reproduced by a failing test before any
  fix. 60 are fixed with that test now passing; the other 10 lived in code with no consumer (the server IV surface,
  an unused discount cache) and were deleted with it. Examples that mattered: Builder max profit took a sampled grid and missed strike kinks (butterfly $1,643 vs true
  $1,736); history charts lagged up to 2.7 h because continuous aggregates were materialised-only (confirmed on prod);
  the implied distribution's CDF was non-monotone in 72 of 596 random fits, feeding probability of profit.
- Numerical checks: Bates characteristic function is a martingale to machine precision; COS matches Black-76 and Merton
  closed forms to 1e-10–1e-7 of the forward; put-call parity exact.
- Consistency: every client batch carries (epoch, seq). The failure study fingerprints every client's book and
  compares across clients and against fresh snapshots.

## 6. Size

Deleted this round: Redis and its circuit breaker, the server IV surface, vestigial worker-pool metrics, dead
`OptionState` fields, dead helpers and debug routes: 1,835 non-blank lines of Go, 153 of web, 40 of compose, three
Go dependencies. Every gate (Go race tests, web type/lint/checks/build, MCP checks and transport tests) is green on
the merged branch.

## 7. Narrative for a Python-track application

The code is Go and TypeScript; the claims that transfer are about data and reliability, and each has an artifact:
1. I measured correctness against an independent source of truth, paired to cancel market noise, and got ~100x.
2. I designed for failure: each dependency has a stated failure mode, an automatic recovery, and a test or an injected
   fault that proves it, plus a list of what is not yet covered.
3. I deleted a component (Redis) because measurements showed it added failure modes and no benefit.
4. I found 70 logic bugs by writing the failing test first, including ones that produce plausible wrong numbers.
5. I keep the numbers honest: where a gauge measured the exchange's delay instead of mine, I changed the gauge's
   threshold and said why, rather than hiding it.
