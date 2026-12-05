# Architecture review: what earns its place

Goal: keep every feature, delete what does not earn its place, and bring the repo to a top-tier standard.
Base: `chore/repo-cleanup` at `c76f07c`. I also read `feat/realtime-backend` (`b097d7e`) and the audit worktrees so
these recommendations fit around the work in flight. Line counts are non-blank lines. "Measured" means I ran it.
"Inferred" means I read it from the code.

## Verdict, ordered by value

| # | Recommendation | Verdict | User-visible effect | Lines removed (est.) | Risk | Check that proves it safe |
|---|---|---|---|---|---|---|
| 1 | Remove Redis entirely: in-process fan-out, no warm restart, no history cache, no breaker | Cut | System page loses the "Redis fallbacks" and "Last Redis error" rows. They measure the component being removed. | ~625 (Go ~500, web ~75, config/docs ~50) | Low-med | `go test -race ./...`; health.check; feedbench after deploy shows wrong-quote % and staleness no worse; a restart gives tracked == priced before `/health/ready` passes |
| 2 | Delete the server IV surface (`/api/iv-surface`, `/api/debug/iv-surface-stats`) | Cut | None (no client calls it) | ~785 Go | Low | `git grep iv-surface` finds only the `/iv-surface → /vol` client redirect; 30-day nginx log grep for `/api/iv-surface` |
| 3 | Reduce `/api/history` to the four fields the client reads | Reshape | None. The 24h payload goes from 56 KB to 12 KB (measured). | ~335 Go (excluding its Redis cache, which is in #1) | Low | Golden test: the old and new handlers return identical `time, mark_price, mark_iv, underlying_price` on a fixed row set; the contract-page charts are unchanged |
| 4 | Merge the latency and freshness trackers into one time-windowed type and drop `worker.go` | Reshape + cut | None. The windows stop shrinking to under 1 s at real-time rates. | ~250 | Low | Window unit test; the System page renders the same fields |
| 5 | Delete `blackscholes_fast.go` except `cumulativeNormal` | Cut | None | ~170 | Low | `go build`, `black76_test` |
| 6 | Collapse the two nginx layers: the edge nginx serves `dist/` itself | Reshape | Fixes headers: HSTS and X-Frame-Options now reach HTML pages, and Cache-Control and Pragma are no longer sent twice (measured) | ~120, one container fewer | Low | `nginx -t`; `curl -I` checks on `/`, `/vol`, `/assets/*.js`, `/api/options` and `/ws` (see §3) |
| 7 | Remove dead `OptionState` fields (`theoretical_price`, `price_deviation_*`, `bates_price*`) and the per-update Black-76 that fills them | Cut | None. `/api/options` shrinks from 774 KB to 635 KB, 18% less (measured). | ~40 | Low | `wire_test`; web `tsc -b`; MCP `npm run check` |
| 8 | Dead web code: unused `types.ts` blocks (`MetricsData`, `IVSurfaceData`, …) and 11 unreferenced exports | Cut | None | ~145 | Low | `tsc -b`, eslint, `vite build` |
| 9 | Dead API helpers and public debug routes (`AddTruncationHeaders`, `EstimateDataPoints`, `AllowedBucketIntervals`, `ValidateUnderlying`, `/api/debug/info`, `/api/db/stats`) | Cut | None (no consumer) | ~80 | Low | `go build`; `git grep` |
| 10 | Fewer dependencies: `gorilla/mux` → Go 1.22 `ServeMux`; `zap` plus 35 `log.Printf` → `log/slog`; one JSON library; drop the unused `golang-lru` require | Reshape | None | ~70, four direct dependencies fewer | Low | Route table test (method and path → handler); `go mod tidy` diff |
| 11 | Delete comment slop: 53 `OPTIMIZATION #n`/`✅ FIX` markers, false comments ("Fetch from Redis" above in-memory reads), the wrong cache-line essay in `types/option.go` | Cut | None | ~80 | None | Review |
| 12 | Liveness that does not gate on optional dependencies | Reshape | None | ~0 | Low | Stop TimescaleDB: `/health` still answers 200 and `/health/ready` reports `db: down` |
| 13 | CI, one runner for the 13 `*.check.ts` files, wire contract fixtures, Go↔TS Black-76 golden vectors | Add | None | +~200 | None | CI goes green on `main` |
| 14 | Optional: Caddy in place of nginx, certbot, `init-ssl.sh` and `renew-cert.sh` | Option | None | ~370 | Med | Rate limits need the caddy-ratelimit plugin, so only do this if certificate renewal by cron hurts |

Items 1–12 remove about **2,650 lines**: ~2,280 Go (39% of 5,854), ~220 TS and ~150 config and docs. Item 13 adds
~200. Item 14 is not counted.

## 1. Redis with one backend process

Every Redis use, traced from `cmd/server/main.go`:

| Use | Where | What it buys with one process | Verdict | Replaced by |
|---|---|---|---|---|
| Pub/Sub fan-out | `live/publisher.go:396-418` PUBLISHes. `websocket/server.go:237-330` subscribes and pushes into its own `s.broadcast`. | Nothing. The publisher and the only subscriber are the same process. The hop adds a network round trip, a second drop point (`server.go:322` drops when the buffer is full, which forces a client resync) and a decode of every batch (`trackPosition`, `server.go:370`) just to recover the seq and epoch the publisher already had. | Cut | `publisher → hub.Broadcast(seq, epoch, msg)`. This path already exists as the fallback (`server.go:568`), and it is the only path the tests exercise (`publisher_test.go` passes `rdb=nil`). Production runs the untested path. |
| `options:latest` warm restart | `publisher.go:400-414` HSETs every changed option. `main.go:86-94` runs `LoadLatest` and then `Store.Seed`. | Nothing. Seed runs first (`main.go:88`), then the blocking `LoadUniverse` loop (`main.go:99-108`) applies `ApplyBookSummary` to every listed instrument (`store.go:138-168`). That overwrites mark, quotes, OI and underlying before HTTP starts at `main.go:207`. Seed only writes entries whose mark is 0 (`store.go:107`). The real-time branch keeps that bootstrap (`feed.go:118-120`). | Cut | The existing boot REST snapshot |
| History query cache | `api/history.go:158-172, 487-501`, 10 s to 5 min TTL | Not observable. Measured from this machine, cache-miss TTFB was 1.24–1.27 s, cache-hit 1.23–1.24 s, and a 31-byte in-memory endpoint 1.25 s. The noise floor (TLS setup) is above any query cost. The 1 s in-process `ResponseCache` already absorbs bursts. | Cut | `ResponseCache`, or `Cache-Control: max-age=<bucket>` |
| Circuit breaker | `cache/circuit_breaker.go` | It wraps only Ping/Get/Set, which serve the history cache and `/health`. The publisher uses the raw client, so the hot path was never behind the breaker. | Cut | Nothing needed |
| `/health` dependency check | `main.go:222-241` | Harmful. When Redis is down, liveness returns 503, although the README says the app degrades cleanly. The `mcp` service `depends_on` a healthy backend. | Cut | See #12 |

Cost on the real-time path (measured): re-marshalling options for the HSET costs 1.25 µs and 561 B per option. A full
2,200-option flush takes 2.74–2.77 ms and allocates 1.23 MB (3 runs, i7-13700K, `encoding/json`; this excludes Redis
I/O and the subscriber's re-decode). At the in-flight cadence that work repeats for every changed option, only to
maintain a copy that boot overwrites (inferred).

Lines removed: `internal/cache` 241; the publisher's Redis code 55; `subscribeToRedis` and its fields ~100;
`main.go` ~32; the history cache ~45; `Store.Seed` 26; web Redis code ~75 (`health.ts:313-345` and the constants,
`SystemPage.tsx:213-251`, `metrics.ts:49-51`, the guide copy); the compose services; `go-redis` and `gobreaker`.
**Ship the web check in the same PR.** `health.ts:317` marks "Redis not configured" as Watch, so cutting only the
server turns the System page yellow.

## 2. Server IV surface vs client SVI

- `internal/compute/ivsurface.go` (623) and `interpolation.go` (75) build a linearly interpolated IV grid for
  `/api/iv-surface` and `/api/debug/iv-surface-stats`. **No client calls either route.** `git grep` across `web/src`,
  `mcp/src` and nginx finds only the client redirect `App.tsx:33` (`/iv-surface → /vol`). The route exists in prod
  (`/api/iv-surface/BTC` answered 200, measured), but nothing calls it. staticcheck also flags
  `rebuildAxesUnsafe` as unused.
- The client SVI (`web/src/vol/{svi,smile,density}.ts`) powers `/vol`, the chain smile, the Builder distribution and
  three MCP tools (`get_vol_surface`, `get_implied_distribution`, `book.ts`). It is the live implementation. Keep it.
- **Cut the server surface**: ~785 Go lines, including `GetIVSurfaceHandler`, the stats handler, `getIntParam`,
  `getFloatParam` and the routes. Audit findings pricing-12/13/14/15 and api-10/11/12 are bugs in this code. With no
  consumer, deleting it resolves them; fixing them would be wasted work.

## 3. Two nginx layers

The edge nginx proxies to a second nginx (`web/Dockerfile` with `web/nginx.conf`) that only serves `dist/`. Measured
on prod:
- `GET /` returns `cache-control` twice and `pragma` twice, one copy from each layer.
- `GET /` and `/vol` carry **no HSTS, X-Frame-Options or X-Content-Type-Options**. Every location-level `add_header`
  in the edge (`location = /`, `location /`, `location /ws`, the static block) cancels the server-level security
  headers. Only `/api/` gets them.
- Static assets send `cache-control` twice.
- `x-served-by: nginx-cloudflare` and 17 `set_real_ip_from` lines are leftovers. DNS resolves straight to the VPS
  (85.190.98.17) and no response carries `cf-ray`.

Reshape: turn `web/Dockerfile`'s final stage into the edge image (`FROM nginx:alpine`, `COPY dist`, `COPY nginx.conf`).
Serve `root /usr/share/nginx/html; try_files $uri /index.html`. Put the security headers in one `include` that every
location uses. Delete `web/nginx.conf`, the `frontend` service, `upstream frontend`, the three proxy locations and the
Cloudflare block. The proof is curl: one Cache-Control header and HSTS on `/`, a deep link like `/option/BTC-…`
returning index.html, `immutable` on assets, and `/api` and `/ws` unchanged. Also drop `Connection "upgrade"` from
`/api/`, which breaks upstream keepalive.

## 4. `websocket/server.go` and `internal/metrics`

Essential, keep: the hub that owns the client set; a snapshot on connect, built in the same hub step as registration;
seq/epoch with client resync, rate-limited (`resyncMinInterval`); the drop-oldest bounded queue; ping/pong; the
snapshot cache keyed by seq. The real-time branch's `PreparedMessage` fits this design.

Leftovers from v1 and the Redis era: `subscribeToRedis` (94 lines), `trackPosition` (it decodes JSON this process just
encoded; pass seq and epoch as typed arguments), the `!ok` branch in `writePump` (`send` is never closed, as
`server.go:106` itself says), and `OptionCacheReader` defined three times (`api`, `websocket`, `database.OptionSource`)
over one `*state.Store`. `Store.GetOptions(ctx, …) (…, error)` takes a context it ignores and returns an error it
never returns, a Redis-shaped signature. The `CheckOrigin` TODO can go: the data is public with no cookies, so
replace the TODO with that reason. Expected size after the real-time branch: ~503 → ~380.

`internal/metrics`:
- `worker.go` (66): vestigial. `Feed.GetWorkerPoolMonitor()` returns nil (`feed.go:281`). `worker_pool` is always
  zero, and only the dead `types.ts` block reads it. The `api.WebSocketClient` interface exists only to reach the
  freshness tracker, which `main.go` already holds. Pass it directly.
- `latency.go` (161) and `freshness.go` (111) are two copies of one ring buffer with its own `sync.Pool`. Both
  numbers feed the System page, so keep the data. But a ring with a fixed sample count turns into a window under 1 s
  at real-time rates: 10,000 samples at ~20k msg/s is 0.5 s (inferred). Replace both with one time-windowed type,
  such as per-second log-linear buckets over 60 s (~110 lines).
- `runtime.go`: keep. The System page reads all of its fields.

## 5. Other findings

| Item | Evidence | Verdict |
|---|---|---|
| `/api/history` computes Greeks averages, OI, volume, 4 SQL z-columns, a hand-rolled Black-Scholes theoretical price, and z-scores of it in Go | `history.go:178-470`. The client reads `time, mark_price, mark_iv, underlying_price` (`history.ts:5-10`) and computes its own z (`zscore.ts`). 78% of the bytes are unused (measured). Audit api-05 and api-07 sit in this code. | Reshape (#3). Keep the bucket alignment. |
| `blackscholes_fast.go`: N(d) table, `DiscountCache`, `FastBlackScholes*` | The only caller of the table is the dead history theoretical price. `DiscountCache` and `FastBlackScholes*` have no callers. Audit pricing-06/07/08 sit here. | Cut (#5) |
| README "Hot-path techniques (measured on v1)" says it lists code "still in use" | The feed decodes with `encoding/json` (`feed.go:206`), not sonic. The N(d) table is off the hot path. | Rewrite with numbers measured on the current code |
| `TheoreticalPrice` reproduces the mark by construction | `store.go:346-354`, whose comment says so. No reader in web or MCP. | Cut (#7) |
| MCP imports web code (`../../web/src/...`, 20+ imports) | This reuse is right: one implementation of SVI, payoff and Greeks. The cost is that it reaches into `features/*/logic.ts`. | Keep. Later, move the pure maths into `web/src/quant/` so `features/` holds only UI. |
| Black-76 in Go and TS | Both are needed. The server serves Greeks and bid/ask IV; the client needs IV shifts and dates for scenarios. | Keep. Add shared golden vectors (#13). |
| Health thresholds in two places | `DATA_AGE_S.down = 30` (`health.ts:58`) and `age < 30` (`main.go:175`) | Keep both, and name the server constant in `/api/metrics` so the client reads it |
| `MethodsSections.tsx` (1,147), `MarketsPage.tsx` (642), `health.ts` (506) | Guide prose is a feature. The health engine is a tested feature (`health.check.ts`). | Keep. Size alone is not a reason to cut. |
| TimescaleDB, persistence worker, continuous aggregates | They are the only source of contract history | Keep. Trimming the unused aggregate columns needs a live-DB migration for little gain, so skip it. |
| `ResponseCache` (168) | It bounds the 774 KB `/api/options` (HTTP fallback and MCP) | Keep |
| Dev hot-reload Docker (`.air.toml`, two `Dockerfile.dev`) | After #1, dev compose only needs TimescaleDB, and `go run` plus `npm run dev` cover the rest | Optional cut (~85) |

## 6. Missing pieces of a top-tier repo

- **CI: there is none** (no `.github/`). Add one workflow with three jobs. Go: `go vet`, `staticcheck`,
  `go test -race ./...`. Web: `tsc -b`, eslint, every check, `vite build`. MCP: `typecheck`, `check`, `build`. Today
  `go vet` and `go test -race` pass (measured).
- **The TS tests have no runner.** There are 13 `*.check.ts` files. MCP's `scripts/check.mjs` runs 4 of them. The other
  9 run only by hand (`sequencer.check.ts:2` says to run esbuild yourself). Add one `check.mjs` that globs `**/*.check.ts`
  and an `npm test` script.
- **Money-path coverage.** Go coverage, measured: compute 8.9% (the dead surface dilutes it), api 18%, feed,
  database and deribit 0%; state 94%, model 85%, pricing 82%. In TS, `position/model.ts` (payoff, PoP, P&L) is
  exercised only through the MCP checks, and `chain/expiryStats.ts` (RR, BF, expected move) has no check. Add direct
  checks for both.
- **Typed boundaries.** The web casts socket and REST payloads (`WebSocketContext.tsx:212,289`,
  `metrics.ts:104 as Metrics`), while MCP parses with zod. Add a contract test: a Go test writes `testdata/wire/*.json`
  (batch, snapshot, metrics) and a TS check parses them against `types.ts`. Wire drift then fails CI.
- **Go↔TS golden vectors** for Black-76 price, Greeks and IV: one JSON file that both `black76_test.go` and a TS check
  read.
- **Observability.** One logger (`slog`, JSON in prod). Time-windowed percentiles (#4). Liveness separate from readiness
  (#12).
- **Reproducible benchmarks.** `chore/bench-harness` adds `tools/feedbench`. Commit its results file with the commit,
  host and run count, and point the README at it in place of the v1 tables.

## Keep (candid)

Bates COS pricer and calibration, `state.Store`, Black-76, client SVI, TimescaleDB history, the hub design, the
`ResponseCache`, MCP's reuse of web maths, the Guide and the client health engine. Each has a consumer and tests or a
clear role. Cutting any of them would remove a feature.

## Sequencing around the work in flight

1. Now, no overlap with the real-time branch: #2, #3, #5, #8, #9, #11. Land the audit findings for that code by
   **deleting it**, not fixing it: pricing-06/07/08/12–15 and api-02/05/10–12 all sit in code with no consumer.
2. After `feat/realtime-backend` merges: #1 (it touches publisher, websocket and main), then #4 and #7. #1 includes
   the web Redis check.
3. Next: #6 and #12 (deploy-only); #10.
4. Last: #13, so CI locks in the smaller base.

## Evidence log

- Dead code: `staticcheck -checks U1000` and `git grep -w` per exported symbol (Go); a grep over every `export` in
  `web/src` against `web/src` and `mcp/src` (TS).
- Prod (read-only `curl`, 2026-12-05): headers on `/`, `/vol`, assets and `/api/index-prices`; the `/api/history`
  hit/miss TTFB (5 timeframes × 2 runs); the history and `/api/options` field-size split; DNS.
- Bench: a copy of `types.OptionState` and `json.Marshal` of 2,200 values, `-benchtime 200x -count 3`, spread 1%.
- Go: `go vet ./...`, `go test -race ./...` (pass), `go test -cover ./internal/...`.
