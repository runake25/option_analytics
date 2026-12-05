# Audit findings: seam `api`

Scope: `internal/api`, `internal/database`, `internal/metrics`, `internal/parser`, `cmd/server/main.go`, `scripts/0*.sql`.
Branch `audit/api`, tests only, nothing fixed.

Run everything (all findings fail, the pre-existing tests still pass):

    go test -race ./internal/api/... ./internal/database/... ./internal/metrics/... ./internal/parser/... ./cmd/...

Run one finding: `go test -race -run 'TestAudit_api05' ./internal/api/`.

Test tooling: `internal/api/auditpg_test.go` and `internal/database/auditpg_test.go` are small in-process
PostgreSQL wire-protocol fakes (pgproto3). No Docker, no real database. The api one answers the history
query with canned rows; the database one accepts the persistence transaction and decodes the binary COPY
rows. The history SQL itself is therefore NOT exercised, only the Go that consumes its rows.

## Findings

| ID | Severity | Summary | Test |
|---|---|---|---|
| api-01 | edge | 400 body is invalid JSON when the input contains a quote | `TestAudit_api01_ValidationErrorBodyIsValidJSON` |
| api-02 | edge (latent, helper unused) | `X-Max-Rows` is `string(rune(n))`, not digits | `TestAudit_api02_TruncationHeaderCarriesDecimalRowCount` |
| api-03 | edge | History queries the DB before rejecting an unparseable instrument name | `TestAudit_api03_InvalidInstrumentRejectedBeforeQueryingDB` |
| api-04 | edge | DB failure returns invalid-JSON, text/plain body that leaks the driver error | `TestAudit_api04_DatabaseErrorBodyIsValidJSONAndDoesNotLeak` |
| api-05 | wrong-number | History theoretical price uses a 365.25-day year; rest of the app uses 365 | `TestAudit_api05_HistoryTheoreticalPriceUses365DayYear` |
| api-06 | crash (latent) | One NaN from the DB turns the whole history response into a 500 | `TestAudit_api06_NaNFromDatabaseDoesNotFailTheWholeResponse` |
| api-07 | edge | `omitempty` drops legitimate zeros (z-score 0, open interest 0) | `TestAudit_api07_ZeroValuesAreNotDroppedFromHistoryPoints` |
| api-08 | latent | CORS preflight never reaches `CORSMiddleware` as wired in main | `TestAudit_api08_CORSPreflightIsAnsweredWhenWiredLikeMain` |
| api-09 | edge | JSON error bodies are served as `text/plain` | `TestAudit_api09_ErrorBodiesAreServedAsJSON` |
| api-10 | edge | `getFloatParam` accepts `NaN` | `TestAudit_api10_FloatParamRejectsNaN` |
| api-11 | wrong-number | IV-surface spot price depends on option order (is an arbitrary expiry's forward) | `TestAudit_api11_IVSurfaceSpotDoesNotDependOnOptionOrder` |
| api-12 | edge | `min_moneyness` above the default max (1.3) yields 200 with an empty grid | `TestAudit_api12_MinMoneynessAboveDefaultMaxIsNotAnEmptyGrid` |
| db-01 | wrong-number (metric) | `snapshots_written` counts failed snapshots, and a good one as 1+N | `TestAudit_db01_FailedSnapshotIsNotCountedAsWritten`, `TestAudit_db01_SuccessfulSnapshotCountsOnce` |
| db-02 | latent | Interval <= 0 passes the constructor, then `time.NewTicker` panics in the worker goroutine | `TestAudit_db02_NonPositiveIntervalDoesNotPanicTheWorker` |
| db-03 | latent / wrong-number | A priced option with `UnderlyingPrice == 0` is persisted and drags the bucket's USD mark price down | `TestAudit_db03_TickWithoutForwardIsNotPersisted` |
| parser-01 | edge | Unparseable expiry token is accepted; `ExpirationTime` silently zero | `TestAudit_parser01_UnparseableExpiryIsAnError` |
| parser-02 | edge | Strike `NaN`, `Inf`, `0` parse as valid | `TestAudit_parser02_NonFiniteOrNonPositiveStrikeIsAnError` |
| parser-03 | latent (resource exhaustion) | Instrument cache grows without bound from URL-supplied names | `TestAudit_parser03_InstrumentCacheIsBounded` |
| metrics-01 | stale-or-lost-data (metric) | Freshness tracker discards every sample older than 10 s, so a stale feed reads as zero latency | `TestAudit_metrics01_FreshnessReportsAFeedThatIsFarBehind` |
| cfg-01 | edge | `envFloat("NaN"/"Inf")` returns the non-finite value instead of the default | `TestAudit_cfg01_EnvFloatRejectsNonFiniteValues` |

### api-01  `internal/api/validation.go:93`
`WriteValidationError` does `fmt.Fprintf(w, "{\"error\":\"%s\"}", err.Error())` and the message echoes the caller's input
(`validation.go:25,29,33`). Input `?start_time=a"b` returns `{"error":"invalid start_time format: must be RFC3339, got a"b"}`.
Right: a JSON document any client can parse (a newline, backslash or quote in the input breaks it; `time.Parse` errors also quote their input).

### api-02  `internal/api/helpers.go:81`
`w.Header().Set("X-Max-Rows", string(rune(maxRows)))` for 1000 gives `"Ϩ"` (U+03E8). Right: `"1000"` (`strconv.Itoa`).
`AddTruncationHeaders` has no caller today, hence latent.

### api-03  `internal/api/history.go:228` (query) before `:233` (parse)
`GetParsedInstrument` runs after `db.Query`. `ValidateInstrumentName` only checks length, so
`/api/history/NOT-AN-INSTRUMENT` (17 chars) issues the history query, then returns 400. Also, with the database down it returns a
500 instead of the 400 it can decide locally. Right: parse first, query only for a name that parses. Test asserts 400 and zero queries (got 1).

### api-04  `internal/api/history.go:224-228` and `:236`
`http.Error(w, fmt.Sprintf("{\"error\":\"database query failed: %v\"}", err), 500)`: Content-Type is `text/plain`,
the message holds the driver error (`relation "option_ticks" does not exist (SQLSTATE 42P01)`, which contains quotes so the body is
not valid JSON) and in real deployments pgx connect errors include host, user and database name. Right: valid JSON, `application/json`,
a generic message (details go to the log, which already happens).

### api-05  `internal/api/history.go:341`
`T := parsed.ExpirationTime.Sub(point.Time).Hours() / (24 * 365.25)`. The rest of the codebase uses 365:
`state/store.go:174,335` (`DaysToExpiry / 365`), `model/calibrate.go:71,259,394`, `compute/black76.go` theta `/365`. Deribit prices with a 365-day year.
Input: call, S = K = 100000, IV 50 %, bucket exactly 30 days before expiry (`BTC-31DEC26-100000-C`, bucket `2026-12-01 08:00Z`).
Right (T = 30/365 = 0.082192): `S*N(d1)-K*N(d2)` = 5713.7675 (`math.Erf`, checked independently). Got 5711.8144 (= the T = 30/365.25 value 5711.8151,
so the lookup-table interpolation error is only 0.0007). Error 1.95 USD, 0.034 %, and it is systematic: `price_deviation` and its z-score inherit a constant bias.
Test tolerance is 0.25 USD.

### api-06  `internal/api/history.go:276-326`, encode at `helpers.go:60`
The columns are Postgres `REAL`, which stores NaN, and `AVG` propagates it into the whole bucket. Scanning gives NaN, `sonic` cannot encode it,
and `WriteJSONResponse` answers 500 `failed to encode response` for the entire window (every other bucket included), and the failure is not cached so it repeats.
Nothing sanitises values on the way in either (`persistence_worker.go:117-130` writes whatever the store holds). Right: 200 with that field dropped or null.
Latent: I could not find a path that puts NaN into the store today (`Black76Greeks` returns zeros for T <= 0 or sigma <= 0).

### api-07  `internal/api/history.go:20-37`
Every optional float is `omitempty`. A bucket whose z-score is exactly 0 (a value equal to the window mean, which any odd symmetric window has) and a bucket with
open interest 0 are indistinguishable from NULL and the keys vanish. Right: 0 serialised as `0`, NULL as absent or `null`. The web client currently ignores the z columns, so no UI impact today.

### api-08  `cmd/server/main.go:215-216` with `api/handlers.go` CORSMiddleware
gorilla/mux only runs `Use` middleware for a matched route. Every route is `.Methods("GET")` (the exceptions have no OPTIONS either), so a preflight `OPTIONS`
gets 405 with no `Access-Control-*` headers and the `OPTIONS` branch in `CORSMiddleware` is dead code. Reproduced by mounting the middleware on a mux router exactly as main does
(main itself is not importable). Impact: any cross-origin request that needs a preflight (custom header such as `Authorization`) fails in a browser; the app's own `fetch` calls are simple GETs behind nginx so nothing shows today.

### api-09  `internal/api/handlers.go:76-84,196,203,206` and `history.go`
Error bodies are JSON text written with `http.Error`, which forces `Content-Type: text/plain; charset=utf-8`. Right: `application/json` (as the success paths and `WriteJSONResponse` already do).

### api-10  `internal/api/handlers.go:55-65`
`v < min || v > max` is false for NaN, so `?min_moneyness=NaN` (or `max_`, `min_days`, `max_days`) is passed to `GetInterpolatedGrid` as NaN;
`cacheKey` is built with `%.2f` of NaN and every comparison against it is false. Right: default (as for other out-of-range values).

### api-11  `internal/api/handlers.go:217` -> `compute/ivsurface.go:634-652`
`RebuildFromCache` sets `SpotPrice` to the `UnderlyingPrice` of the last option it iterates. For Deribit that field is the expiry's forward (history.go:337 says so itself),
and `GetOptions` returns options sorted by instrument name, so the "spot" is the forward of whichever expiry sorts last
(`BTC-9...` after `BTC-31...`). Moneyness (K/S) and the filter window are computed from it. Input: a near expiry with forward 100000 and a far expiry with forward 104000:
`spot_price` is 104000 in one order and 100000 in the other. Right: one value regardless of order, ideally the index price (the handler is not given it).
Root cause is in `compute` (another seam); reachable and visible through the api handler, so reported here.

### api-12  `internal/api/handlers.go:226-230`
`getFloatParam(r, "max_moneyness", 1.3, minMoneyness, 3.0)` range-checks only a supplied value; the default 1.3 is returned unchecked.
`min_moneyness` may be as large as 2.0 so `?interpolate=true&min_moneyness=1.5` runs the grid over [1.5, 1.3] and returns 200 with `calls: []`, `puts: []`
even when strikes at 1.5/1.7/1.9 x spot exist. Right: a max no smaller than min, or a 400. Same for `min_days` > default `max_days`? (not possible: 365 = max allowed min).

### db-01  `internal/database/persistence_worker.go:136,147`
`atomic.AddUint64(&w.snapshotsWritten, 1)` runs before the insert (so a failed snapshot counts), then `AddUint64(..., uint64(len(options)))` runs after it.
Test A: forced failure, `snapshots_written` is 1, want 0. Test B: one good snapshot of 3 options, `snapshots_written` is 4, want 1 (or, if the metric is meant as rows,
3 and the pre-increment is the bug; either way 4 is wrong). Surfaces on `/api/metrics` `persistence_worker.snapshots_written`.

### db-02  `internal/database/persistence_worker.go:85`
`NewPersistenceWorker(..., 0)` is accepted; `Start` then panics in the goroutine with "non-positive interval for NewTicker", killing the server process.
Not reachable from main today (`envDuration` rejects <= 0), hence latent.

### db-03  `internal/database/persistence_worker.go:116-132`
`GetOptions` filters only `MarkPrice > 0`. `state.ApplyMarkPrices` (store.go:200-203) sets `MarkPrice` while `UnderlyingPrice` stays 0 until the basis and spot are known,
so such an option is written with `underlying_price = 0`. The history SQL averages `mark_price * underlying_price`, so that row contributes 0 USD to its bucket.
Right: skip ticks without a forward (the column is NOT NULL, a 0 is not an observation). Whether this window is reachable in production (start-up before the first book summary) is not proven; test uses a store-shaped input.

### parser-01  `internal/parser/cache.go:96-100`
`parseExpirationTime` returns `time.Time{}` on error and `parseAndCache` ignores it. `BTC-NOTADATE-100000-C`, `BTC-30FEB26-100000-C` parse without error.
History then reports `theoretical_price` absent with a 200 for a nonsense name; `PrePopulateCache` stores the same zero expiry. (`state.newEntry` guards with `IsZero`, the history handler does not.)
Right: error, like an unknown option type.

### parser-02  `internal/parser/instrument.go:28`
`strconv.ParseFloat` accepts `NaN`, `Inf`, `infinity` and `0`. `BTC-25OCT26-NaN-C` returns strike NaN, `...-Inf-C` returns +Inf. Right: error for non-finite or non-positive strikes.

### parser-03  `internal/parser/cache.go:34-48`
`GetParsedInstrument` stores every parseable name forever and the history handler feeds it the URL path element, so
`/api/history/BTC-25OCT26-<n>-C` for n = 1..N grows a `sync.Map` without limit. After 200,000 distinct names the map holds 200,000 entries (test bound 50,000; Deribit lists a few thousand BTC/ETH options).
Right: parse without caching for names not in the live universe, or a bounded cache. nginx limits to 100 r/s, which still means 360k entries per hour.

### metrics-01  `internal/metrics/freshness.go:62-66`
`if latency < 0 || latency > 10*time.Second { return }` is commented as "bad timestamp", but a feed that is 30 s behind produces exactly these latencies.
50 samples 30 s old: `Count 0`, `P50Us 0` (identical to a tracker that never received data, and to a perfect feed). Right: record them (cap or flag only negative skew).
`last_update_ms` also starts at construction time, so an idle tracker reports a fresh update.

### cfg-01  `cmd/server/main.go:263-268`
`envFloat` uses `strconv.ParseFloat`, which accepts `NaN`/`Inf`. `MAX_STRIKE_DISTANCE=NaN`: `distance <= NaN` is false for every instrument (`deribit/instruments.go:213`), the universe is empty
and the 10-attempt startup loop ends in `log.Fatalf`; `=Inf` or `+Inf` keeps every strike; `-Inf` keeps none. Right: fall back to the default like any other unparseable value. (Negative finite values have the same empty-universe effect and are not tested; `envInt` also accepts 0 and negatives for `EXPIRY_MONTHS`.)

## Suspected, not reproduced

- sql-01 stale newest point (`scripts/03_aggregates.sql`, `docker-compose.prod.yml:26` uses `timescale/timescaledb:latest-pg16`). Since TimescaleDB 2.13 continuous aggregates default to `materialized_only = true`,
  and policy refreshes cover only the buckets fully inside `[now - start_offset, now - end_offset)`. So the last visible bucket is: 1 min cagg, 1-2 min old; 15 min cagg, 15-30 min old
  (refresh every 15 min, bucket must be complete); 1 h cagg, 1-2 h old. The 4h/24h/7d charts therefore end up to 2 h before "now" while the contract page also shows live values.
  Not reproduced: no TimescaleDB without Docker here. Fix to check: `ALTER MATERIALIZED VIEW ... SET (timescaledb.materialized_only = false)`.
- sql-02 `docker-compose.prod.yml:49` healthcheck `pg_isready` goes through the unix socket. During first-boot init the entrypoint runs a temporary socket-only server, so the container can report healthy
  while `01-03_*.sql` are still running and TCP is closed; the backend then fails `NewTimescaleDB` once and runs with history disabled (no retry, `/api/history` route never registered) until restarted. First deploy only; not reproduced.
- persist-01 `bid_price`/`ask_price` are written as 0.0 when the book side is empty although the columns are nullable (no reader today).
- cache-01 `ResponseCache` has no size bound and is keyed by the raw query string, so distinct query strings each hold a response (the options chain can be MBs) for TTL + up to 10 s until the cleanup tick.
  nginx caps request rate, no cap on entries. Not tested: no objective bound.
- cache-02 The middleware TTL is `PUBLISH_INTERVAL`, applied to every GET including `/health` and `/health/ready`. Raising `PUBLISH_INTERVAL` for any reason delays readiness flips by the same amount.

## Checked and fine

- `alignHistoryWindow` / `floorToStep`: floors on unix seconds, negative remainders handled, independent of client zone; `historyCacheKey` includes instrument, timeframe, aligned start and end.
- `historyCacheTTL` clamps (existing tests), TTL <= bucket so a cached body is at most one bucket stale.
- `ValidateTimeRange`: RFC3339 with offsets and fractions, start >= end rejected, exactly 90 days accepted, > 90 days rejected, huge spans do not overflow into a negative Duration.
- History window semantics `bucket >= start AND bucket < end` with bucket-aligned start: the first bucket is complete, the last includes the in-progress bucket for raw ticks; table/column per timeframe matches `historySources` (existing test) and bucket widths divide the Timescale default origin, so `time_bucket` boundaries are epoch-aligned for 30 s, 1 m, 5 m, 15 m, 1 h.
- Put formula `K(1-N(d2)) - S(1-N(d1))` and call formula in the history handler, both from the forward with r = 0 (matches Deribit); N(d) lookup interpolation error measured at 7e-4 USD at S = 1e5, clamping at |d| >= 5 only matters below 1e-6 relative.
- Empty result: `data` is `[]` (non-nil), `count` 0; z-scores guarded by `stddev > 0` and `len > 1`; `NULL` columns map to zero values without panics.
- Redis cache wiring in the handler: nil `RedisGetter` interface is only ever a true nil (main assigns it only on success); a Get error or nil body falls through to the DB; Set uses its own context.
- `ResponseCache` / `CacheMiddleware`: race-clean under 50 goroutines x 200 requests with `-race`; only 200 GETs cached; WebSocket upgrades bypass; Hijacker/Flusher forwarded; `X-Cache` set before the handler runs; replayed headers can be mutated by a client without affecting the cache (slice cap = len).
- `GetModelHandler`: BTC/ETH case-insensitive, 503 + `Retry-After` when uncalibrated, nil result handled.
- `GetMetricsHandler`: nil persistence worker and nil worker-pool monitor handled (main passes an untyped nil interface, no typed-nil trap); `feed.Status` returns `data_age_seconds` as float64 so the readiness type assertion holds, -1 when no data keeps `/health/ready` unready.
- `metrics`: ring-buffer wrap and sample counting, `percentile` interpolation (type 7), min/max/mean, `Reset`, pooled slices never exceed 10000, `NewLatencyTracker` bounds, `RuntimeMonitor` GC pause index `(NumGC+255)%256`, alloc rate / GC frequency guards.
- `database/timescale.go`: URL validation, ping failure closes the pool, utilisation maths guarded for `MaxConns == 0`, `Close` nil-safe.
- `PersistenceWorker` insert path: temp table `LIKE option_ticks INCLUDING ALL`, explicit COPY column order matches the table, upsert is idempotent for a repeated second (`ON CONFLICT (time, instrument_name)`), `Stop` waits for the goroutine, shutdown order in main stops the worker before closing the pool. Verified end to end against the wire fake (3 options -> 3 binary COPY rows, REAL columns decoded).
- Retention vs refresh windows in `scripts/02/03*.sql`: raw 4 h; 1 min cagg refresh window 15 min; 15 min and 1 h cagg refresh windows 3 h (< 4 h raw retention, with the 30-minute chunk granularity as extra margin), so no refreshed bucket is recomputed from dropped raw rows. Cagg retention 4 h / 3 d / 10 d covers the 4h / 24h / 7d charts. `ON CONFLICT` upserts only touch the newest chunk, never a compressed one (`compress_after` 1 h).
- `cmd/server/main.go`: `envDuration` rejects <= 0, `envList` trims and upper-cases, deferred close order (worker -> DB), `dependencyChecks` takes concrete pointers (no typed-nil), pprof gated by env, history route only mounted when the DB is up.
- `parser`: `sync.Map` cache is race-clean (`-race` benchmarks and tests), option type letters strict, 4-part split strict, expiry 08:00 UTC matches Deribit, two-digit year and 1-2 digit day parse, `time.Parse` month names accept the upper-case Deribit form.
