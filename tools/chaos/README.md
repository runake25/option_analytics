# Chaos study: what a client sees when Deribit fails

Seven injected failures against the real backend binary and the real-time pipeline
(`ticker.{inst}.100ms` + `quote.{inst}` for ~2,200 options over `FEED_SHARDS=4` Deribit
connections, batches published as soon as the store changes with a 25 ms floor). 50 WebSocket
clients follow the browser's reconnect, sequence and resync rules
(`web/src/contexts/WebSocketContext.tsx`, `web/src/lib/sequencer.ts`). One command:

```sh
go run ./tools/chaos -n 50 -out out/        # about 10 minutes; writes out/results.json and out/raw.json
```

**One host, one run.** WSL2 on an i7-13700K (kernel 6.18), 5 Dec 2026 (UTC+8), backend pinned to
4 cores, clients on the others over loopback. Market data is **live Deribit from WSL, RTT about
300 ms**, so every Deribit round trip (instrument listing, subscribe) is slow compared with a
cloud host next to the exchange. Redis and TimescaleDB are not used (the backend falls back to
in-process broadcast). Cold start to `/health/ready` 200: 4.2 s.

## Method

- A **relay** sits between the backend and Deribit (`DERIBIT_WS_URL`). One relay session is one
  shard. It can reset every session, reset one, forward nothing on open sockets, or refuse new
  connections.
- A **REST proxy** does the same for the instrument listing. The REST base URL is a constant, so
  the build swaps that one literal for the proxy address through `go build -overlay` (the repo is
  untouched). The same overlay moves the hardcoded `:8080` listen address, which another process
  held on this host.
- Each scenario has a steady window (15 s) before the fault and a recovery window (25 s) after it
  clears (30 s for the kill-and-restart ones, 90 s for the clean blackout rerun). The study waits
  until `/health/ready` has been 200 for 5 s before each steady window.
- `/health`, `/health/ready` and `/api/metrics` are sampled once a second.

## Definitions

- **Screen age:** time since the client last received a batch that changed at least one row
  (client clock). The wire carries only a batch `ts` (server clock) and row timestamps at
  one-second resolution, so this uses neither. Steady-state maximum: 0.2 to 0.8 s.
- **Silent instruments:** instruments in the client's book with no update for 5 s. Needed because
  with four shards, one dead shard leaves the screen age at zero while a quarter of the chain
  freezes. Steady-state maximum: 20 to 110 of ~2,200 (illiquid strikes).
- **Degraded:** disconnected, or book not yet verified consistent, or screen age over 5 s.
- **Recovery:** from the fault start (or from the heal) until the last client stops being degraded.
- **Consistency:** each client's book is reduced to an order-independent hash of every field and
  compared across clients at every `(epoch, seq)`; every 15 s a fresh connection (snapshot plus
  the next batch) is compared as well.
- **Alerts:** the System-page checks recomputed from the once-a-second samples.
- **Publish to client:** receive time minus batch `ts`, same clock. Steady state across all
  scenarios: median 1 to 3 ms, p99 10 to 16 ms, max 14 to 31 ms (loopback, 50 clients).

## Results

| Scenario | What clients saw | Why | Recovery | Alerts |
|---|---|---|---|---|
| **1. Socket reset** (all 4 sessions closed once) | Nothing visible. 0 disconnects, 0 gaps, screen age peaked 2.9 s (steady 0.24 s), 81 silent instruments (steady 44). | All four shards redial after a 1 s backoff and resubscribe; the store keeps the last values. | Clients never degraded (0 s). Server: shards delivering again at +3.9 s. | Readiness Down +0.9 to +3.9 s; "Deribit stream" Down +1.9 to +3.9 s. |
| **2. Silent stall** (sockets open, nothing forwarded, 30 s) | All 50 clients frozen. Screen age rose to 36.5 s. 0 disconnects, 0 gaps; the clients' own 60 s socket-stale rule never fired because the socket stayed open. | The backend noticed after `streamSilence` (5 s), redialled into sessions that were also silent, backed off 2, 4, 8, 16 s (16 reconnects in 38 s), and recovered on the first attempt after the heal. | 36.4 s from fault, **6.4 s after heal**. | Data age ≥ 3 s at +3.9 s, readiness Down +5.9 s, no batch for 10 s at +9.9 s, ≥ 10 s at +10.9 s, ≥ 30 s at +29.9 s; all clear at +37.9 s. |
| **3. Blackout** (refused 60 s, clean run) | Frozen for 64.5 s. At 60 s each client's own stale rule closed the socket and HTTP polling began (one 770 KB `/api/options` each); reconnect at 61 s, snapshot in 35 ms, still not consistent until data flowed. 0 gaps. | Shards redial with doubling backoff (20 reconnects in 60 s); the first retry after the heal succeeded and data resumed 4.5 s after it (dial plus resubscribe over a 300 ms link). | 64.5 s from fault, **4.5 s after heal**. | Readiness Down +0.9 to +64.9 s; data age ≥ 3 s at +3.9 s, ≥ 10 s at +10.9 s, ≥ 30 s at +30.9 s. |
| **4. One shard reset** (1 of 4) | Nothing visible: screen age 0.2 s, 0 disconnects, 0 gaps. Up to 322 instruments (about 15%, one shard's share) went silent for over 5 s (steady 70). | The other three shards keep feeding; the reset shard resubscribes about 3 s later. | Clients never degraded. Readiness 503 for 3.0 s. | **Readiness Down +0.9 to +3.9 s** although three quarters of the chain never stopped (see gaps). |
| **5. Backend restart** (SIGTERM, new process at once) | All 50 disconnected and reconnected together at **3.0 s** (the 1 s, 2 s backoff ladder, no jitter in this fleet), snapshot 39 to 50 ms after connect, 0 gaps. | Process gone in 21 ms; HTTP back at +2.8 s (instrument listing over a 300 ms link); clients wait for their retry, then need the first batch. | **4.3 s** from the kill; 1.5 s after `/health` answered. | Liveness Down +0.8 to +2.8 s; readiness Down to +4.8 s. |
| **6. One stuck client** (stops reading 60 s) | The 50 healthy clients: publish-to-client p99 10 ms before and during, max 17 and 18 ms; 0 disconnects. Stuck client: the server dropped it at **+48 s**, but the client only noticed on resuming: it drained 1,253 buffered batches (seq 1049 to 2301, first one 59.9 s old) in 1.2 s, then saw the close at +60.2 s, reconnected, snapshot at seq 2301, consistent. | Per-client write pump and a bounded drop-oldest queue: one consumer cannot stall the hub. On loopback the kernel buffers hid the backlog; the write timeout cut it. | Healthy clients: unaffected. Stuck client: 1.2 s after resume. | None fired. No metric counts clients cut for being slow. |
| **7. Deribit unreachable at backend start** (REST and WebSocket refused 60 s) | The process **does not crash** (85d3321): HTTP up at +1.0 s, readiness 503. Clients connected at +1.0 s but received **nothing for 66 s**: with an empty store the hub sends no snapshot. Each client saw 3 sequence gaps and 2 resync requests during the startup. | `LoadUniverse` fails once, `Feed.Run` retries forever. First snapshot 6 s after the heal. | 67.2 s from the kill; **7.2 s after heal**. | Liveness Down +0.05 to +1.05 s; readiness Down to +68 s; no batch for 10 s at +11 s. |

**Consistency across the whole run:** 0 sequence gaps in scenarios 1 to 6; 0 books off the
majority in 427,777 client-book comparisons at 8,570 `(epoch, seq)` positions; 1,400 of 1,400
probe comparisons matched. The blackout rerun adds 120,199 comparisons, 0 off.

## Gaps found (reported, not fixed)

1. **One shard blip pulls the whole instance out of rotation.** `Connected()` needs every shard
   delivering, so scenario 4 turned `/health/ready` to 503 for 3 s while 75% of the chain never
   stopped and no client was affected.
2. **Reconnect backoff is only reset after a connection lived a full minute.** Run back to back,
   the stall scenario left the shards at a 32 s backoff, and the next blackout still had them in
   a 60 s sleep when the relay healed: 50 of 50 clients were unrecovered 25 s after the heal (in
   the first, chained run). Run alone, the same blackout recovered 4.5 s after the heal. Backoff
   is capped at 60 s, so the worst case after a long outage is a minute of frozen data after
   Deribit is back.
3. **A live socket with no data and no snapshot looks healthy to the client.** In scenario 7 the
   hub accepts the WebSocket but sends nothing while the store is empty, so the browser shows an
   empty table for the whole outage. Only after 60 s of silence does the client's stale rule fire.
4. **Frozen data on an open socket is only caught by the server's 5 s silence rule and the clients
   cannot tell.** In scenarios 2 and 3 clients stayed connected showing data up to 36 s old; the
   first signal is the server's data-age alerts at +3.9 s. A staleness flag in the batch stream
   would let the UI say "stale" at 3 s.
5. **No metric for slow clients cut by the server** (scenario 6).
6. A stuck client that resumes first replays a minute of stale batches before it sees the close.

## What this did not cover

- **Production network:** loopback clients, a 300 ms WSL to Deribit link, no packet loss or jitter.
- **Repeats:** each scenario ran once (the blackout twice, for the reason in gap 2); no confidence
  intervals.
- **Browser jitter:** the fleet's reconnect ladder has no jitter, so scenario 5's 3.0 s lockstep
  reconnect is the worst case. The web client gained jitter in 44a29d0, after this fleet's
  constants were copied.
- **HTTP polling fallback:** the fleet polls while disconnected but does not treat a poll as a
  screen refresh, so degraded time in scenarios 3 and 7 is longer than a real tab would show.
- **Redis and TimescaleDB failures:** both are out of the pipeline for this run.
- **Deribit-side behaviour:** rate limits, subscribe errors and Deribit's own heartbeat
  (`set_heartbeat`) timeouts were not injected; the relay only resets, stalls or refuses.
- **Memory pressure and CPU starvation:** the backend had 4 free cores and no memory cap.
