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
  untouched). The backend listens on `HTTP_ADDR` (default port 18090 here, because another
  process held 8080).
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

The study ran twice with the same tool. **BEFORE** is `integrate/realtime` at 44a29d0 (5 s shard
silence rule, shard backoff that doubles to 60 s and resets only after a connection has lived a
minute, Redis still in the tree but unused). **AFTER** is the same branch at 66007c6 and later
(backoff resets once a connection delivers data, capped at 10 s; Redis removed; lazy DB pool).
Both runs: 50 clients, live Deribit, RTT about 300 ms. Where only one number is shown, BEFORE and
AFTER agree within noise.

| Scenario | What clients saw | Why | Recovery, BEFORE / AFTER | Alerts (AFTER) |
|---|---|---|---|---|
| **1. Socket reset** (all 4 sessions closed once) | Nothing visible. 0 disconnects, 0 gaps; screen age peaked 2.5 to 2.9 s (steady 0.2 s). | All four shards redial after a 1 s backoff and resubscribe; the store keeps the last values. | Clients never degraded: 0 s / 0 s. | Readiness Down +1.0 to +3.0 s; "Deribit stream" Down +2.0 to +4.0 s. |
| **2. Silent stall** (sockets open, nothing forwarded, 30 s) | All 50 clients frozen: screen age 36.5 s / 31.5 s. 0 disconnects, 0 gaps; the clients' own 60 s stale rule never fired because the socket stayed open. | The backend noticed after 5 s of silence, redialled into sessions that were also silent, and recovered on the first attempt after the heal. BEFORE the backoff had grown to 16 s (16 reconnects); AFTER it is capped at 10 s (22 reconnects). | **36.4 s / 31.5 s** from the fault; **6.4 s / 1.5 s after the heal.** | Data age ≥ 3 s +3.0 s, ≥ 10 s +10.0 s, ≥ 30 s +30.0 s, no batch for 10 s +11.0 s; readiness Down +6.0 to **+42.0 s**, 10 s after data was flowing again. |
| **3. Blackout** (refused 60 s, run after the stall) | All 50 frozen for 60 s. At 60 s each client's own stale rule closed its socket and polled once (about 660 KB each); reconnect at 61 s. 0 gaps. **BEFORE: only 4 feed reconnects were counted, the shards were asleep in a 60 s backoff inherited from the stall, and 50 of 50 clients were still unrecovered 25 s after the heal.** AFTER: 32 reconnects and all 50 recovered. | The old backoff reset only after a connection lived a full minute, so the stall's 32 s backoff carried into the blackout and doubled to the 60 s cap. The fix resets it when data arrives and caps it at 10 s. | BEFORE: **not recovered** within 25 s of the heal. Run alone (fresh backoff): 64.5 s from the fault, 4.5 s after the heal. **AFTER: 66.5 s from the fault, 6.5 s after the heal.** | Readiness Down +1.0 to +67.0 s; data age ≥ 3 s +3.0 s, ≥ 10 s +10.0 s, ≥ 30 s +30.0 s. |
| **4. One shard reset** (1 of 4) | Nothing visible: screen age 0.27 s, 0 disconnects, 0 gaps. Up to 322 instruments (about 15%, one shard's share) were silent for over 5 s BEFORE (steady 70). | The other three shards keep feeding; the reset shard resubscribes about 2 to 3 s later. | Clients never degraded. | **Readiness Down +0.9 to +2.9 s** (BEFORE +3.9 s) although three quarters of the chain never stopped (gap 1). |
| **5. Backend restart** (SIGTERM, new process at once) | All 50 disconnected and reconnected together at **3.0 s** (the 1 s, 2 s backoff ladder; this fleet has no jitter), snapshot 30 to 50 ms after connect, 0 gaps. | Process gone in 20 ms; HTTP back at +2.7 s (instrument listing over a 300 ms link); clients wait for their retry, then need the first batch. | **4.3 s / 4.2 s** from the kill; 1.5 s after `/health` answered. | Liveness Down +0.9 to +2.9 s; readiness Down to +4.9 s. |
| **6. One stuck client** (stops reading 60 s) | The 50 healthy clients: publish-to-client p99 10 ms before and 9 to 10 ms during, max 17 to 18 ms; 0 disconnects. Stuck client: the server dropped it at **+48 s / +35 s**, but the client noticed only on resuming: it drained about 1,300 buffered batches (first one 60 s old) in 1.27 s, then saw the close at +60.2 s, reconnected, snapshot at seq 2436, consistent. | Per-client write pump and a bounded drop-oldest queue: one consumer cannot stall the hub. On loopback the kernel buffers hid the backlog; the write timeout cut it. | Healthy clients unaffected. Stuck client: 1.26 s after resume. | None fired. No metric counts clients cut for being slow. |
| **7. Deribit unreachable at backend start** (REST and WebSocket refused 60 s) | The process **does not crash** (85d3321, in both runs): HTTP up at +0.2 s to +1.0 s, readiness 503. Clients connected within 1 s but received **nothing for 66 s to 68 s**: with an empty store the hub sends no snapshot. Each client saw 3 sequence gaps and 2 resync requests during startup. | The first listing fails, `Feed.Run` retries forever. First snapshot about 6 to 8 s after the heal. | **67.2 s / 69.2 s** from the kill; 7.2 s / 9.2 s after the heal. | Readiness Down +0.2 to +69.2 s; no batch for 10 s at +10 s. |

**Consistency, AFTER run:** 0 sequence gaps in scenarios 1 to 6; 0 books off the majority in
397,425 client-book comparisons at 7,965 `(epoch, seq)` positions; 1,350 of 1,350 probe
comparisons matched. BEFORE run: 427,777 comparisons, 0 off; 1,400 of 1,400 probes matched. The
clean blackout rerun adds 120,199 comparisons, 0 off.

## Gaps found

1. **One shard blip pulls the whole instance out of rotation.** `Connected()` needs every shard
   delivering, so scenario 4 turns `/health/ready` to 503 for 2 to 3 s while 75% of the chain never
   stopped and no client was affected. **Fixed after the study** (f766738): ready now means every
   shard delivered data in the last 10 s, so a reconnect shorter than that stays ready. Unit-tested,
   not re-run here.
2. **Fixed: reconnect backoff reset only after a connection lived a full minute** (scenario 3
   BEFORE: 50 of 50 clients unrecovered 25 s after the heal). AFTER the worst case is the 10 s cap.
3. **A live socket with no data and no snapshot looks healthy to the client.** In scenario 7 the
   hub accepts the WebSocket but sends nothing while the store is empty, so the browser shows an
   empty table for the whole outage. Only after 60 s of silence does the client's stale rule fire.
   **Fixed after the study** (d286688): an empty store now sends an empty snapshot at the current
   seq/epoch, so later batches apply without gaps or resyncs. Unit-tested, not re-run here.
4. **Frozen data on an open socket is only caught by the server's 5 s silence rule and the clients
   cannot tell.** In scenarios 2 and 3 clients stayed connected showing data up to 31 to 66 s old;
   the first signal is the data-age alert at +3 s. A staleness flag in the stream would let the UI
   say "stale" at 3 s. Still open.
5. **Readiness lags data after a stall:** in scenario 2 AFTER, data was flowing at +31.5 s but
   readiness stayed 503 until +42 s (some shards still dialing, up to the 10 s cap).
6. **No metric for slow clients cut by the server** (scenario 6), and a stuck client that resumes
   replays a minute of stale batches before it sees the close.

## What this did not cover

- **Production network:** loopback clients, a 300 ms WSL to Deribit link, no packet loss or jitter.
- **Repeats:** each scenario ran once per build (the BEFORE blackout also once alone); no
  confidence intervals. Differences of 1 to 2 s between BEFORE and AFTER, such as scenario 7's
  67.2 versus 69.2 s, are within what one run cannot separate.
- **Browser jitter:** the fleet's reconnect ladder has no jitter, so scenario 5's 3.0 s lockstep
  reconnect is the worst case. The web client gained jitter in 44a29d0, after this fleet's
  constants were copied.
- **HTTP polling fallback:** the fleet polls while disconnected but does not treat a poll as a
  screen refresh, so degraded time in scenarios 3 and 7 is longer than a real tab would show.
- **Redis and TimescaleDB failures:** both are out of the pipeline for this run (Redis is removed
  in AFTER).
- **Deribit-side behaviour:** rate limits, subscribe errors and Deribit's own heartbeat
  (`set_heartbeat`) timeouts were not injected; the relay only resets, stalls or refuses.
- **Memory pressure and CPU starvation:** the backend had 4 free cores and no memory cap.
