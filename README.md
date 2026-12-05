<div align="center">

# Option Analytics

**Real-time analytics for BTC and ETH options on Deribit: a Go pricing and calibration backend, and a chain-first trading UI.**

[![Go](https://img.shields.io/badge/Go-1.23-00ADD8?logo=go&logoColor=white)](https://go.dev/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![TimescaleDB](https://img.shields.io/badge/TimescaleDB-PG16-FDB515?logo=postgresql&logoColor=white)](https://www.timescale.com/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

### [Live demo → the volatility surface](https://optiondashboard.site/vol)

SVI smiles per expiry, the Bates fit and its residuals, live. The [option chain](https://optiondashboard.site) and the
[pipeline health](https://optiondashboard.site/system) are one click away.

</div>

Deribit streams option tickers, but it does not tell you where volatility sits across strikes and expiries, what a
multi-leg structure pays, or how a quote compares with a fitted model. This project does that, live:

- It tracks **every listed BTC and ETH option (~2,200)** in real time: each one streams its own
  `ticker.{instrument}.100ms` (mark, IV, forward, open interest, volume) and `quote.{instrument}` (best bid/ask, unaggregated)
  channel, ~4,400 channels over 4 WebSocket connections, plus the spot index.
- It computes **Greeks and bid/ask IV locally with Black-76**, checked against Deribit's own ticker (median error
  < 0.1% for delta, vega and theta).
- It **calibrates a Bates model** (Heston + Merton jumps, priced with the COS method) to each underlying's chain
  **every 15 s** and publishes a model IV for every contract.
- It fits an **SVI smile per expiry**, with a butterfly-arbitrage check, ATM term structure and 25Δ risk reversal and
  butterfly.
- It sends each browser **only what changed, as soon as it changes** (at most every 25 ms, sequence-numbered so a client
  can prove it missed nothing), and keeps minute history in TimescaleDB.

**Measured against Deribit itself** (an independent probe compares the bid/ask on screen with Deribit's own quote feed
every 50 ms): a displayed quote is wrong **0.13–0.26% of the time** and a quote change reaches the browser in **~20 ms
(p50)**. The previous, budget design was wrong 26% of the time with a 4–6 s delay. See [Measuring it](#measuring-it)
and [Reliability](#reliability).

> Everything that looks like trading is **simulated**: books live in your browser and no page ever sends an order.

## What's on the site

| Page | What it does |
|---|---|
| **Markets** `/` | Underlying, expiry and a calls &#124; strike &#124; puts ladder with IV heat and OI bars. Above the ladder sit the expiry's time left, forward, ATM IV and 1σ move; **More** opens 25Δ RR, straddle, fly, 24h premium, OI and put/call. The chain opens on the first expiry at least 7 days out, and **Near ATM** shows strikes within ±2σ of the forward. Click an ask to add a simulated long, a bid for a short; right-click takes one back off, and `b` / `s` do the same from the keyboard. An optional side panel shows the smile (market vs Bates) and the simulated book. **Most active** and **Watchlist** are separate views. `Ctrl K` searches with queries like `btc 70k call dec`. |
| **Contract** `/option/:name` | Live quote with **bid/ask size**. Shows the **cost of crossing** against mark beside each Add button and whether you already hold the leg. Also: Greeks in natural units, history with window mean and ±1σ/±2σ bands, and the contract's place on its smile. |
| **Builder** `/builder` | **This book**: strategy templates solved on the live chain; payoff at expiry and on any date with an IV shift and the market-implied distribution; max P&L, breakevens, probability of profit and net Greeks; a spot × vol scenario grid. Hedge ideas are ranked by risk removed per dollar and previewed before you add them. **All books**: every book's P&L and Greeks, all positions, portfolio risk and CSV export. Books can be shared by link. |
| **Volatility** `/vol` | Strike × expiry IV heatmap, per-expiry SVI smiles with bid/ask whiskers and the Bates overlay, a Bates fit-by-expiry table, ATM term structure and 25Δ RR/BF on a √time axis. CSV and JSON export. |
| **System** `/system` | Health summary, latency percentiles per pipeline stage (including publish to your tab), throughput, reliability counters, Go runtime and calibration timing. |
| **Guide** `/guide` | How to use each page, and how every number is computed (Black-76, SVI, Bates calibration, expected move, distribution, fees, scenarios, hedges), with live values. |

## MCP server

`mcp/` is a read-only, simulation-only [MCP](https://modelcontextprotocol.io) server. Connect an AI client to
`https://optiondashboard.site/mcp` and it can read the live BTC and ETH option market, price a strategy or look at an
existing position, and get back the numbers, a payoff or smile chart as a PNG, and a link that opens the book in the
Builder. In Claude Code: `claude mcp add --transport http options-desk https://optiondashboard.site/mcp`. Tools,
other clients, local use and limits are in [mcp/README.md](mcp/README.md).

## Architecture

```
Deribit WSS, 4 connections (instruments hashed across them):
  ticker.{inst}.100ms  mark, IV, forward, OI, volume    ~1,800 msg/s
  quote.{inst}         best bid/ask, real time          ~400-500 msg/s
  deribit_price_index.{btc,eth}_usd                     spot
Deribit REST: instrument list at start and every 10 min (new strikes and expiries)
      │
      ▼
┌───────────────────────────────────────────────────────────────────┐
│ Go backend (single process)                                       │
│  feed ──► state.Store (in-memory chain, RWMutex, dirty set)       │
│            · newest exchange timestamp wins across connections    │
│            · Black-76 Greeks + bisection bid/ask IV               │
│  model.Calibrator (every 15 s): Bates fit per underlying,         │
│            atomic.Pointer swap ──► GET /api/model/{BTC|ETH}       │
│  publisher (on change, ≥ 25 ms apart) ──► /ws hub (in process)    │
│  persistence (every 60 s) ──► TimescaleDB (hypertable, 1m/15m/1h  │
│            continuous aggregates, compression, retention)        │
└───────────────────────────────┬───────────────────────────────────┘
                                ▼
     /ws hub ──► browsers: snapshot on connect, then diffs (permessage-deflate)
```

## Reliability

Every dependency has a stated failure mode, an automatic recovery, and a test or an injected fault that proves it.
Liveness (`/health`) answers "can this process serve?"; readiness (`/health/ready`) answers "is the data fresh?".

| Failure | What users see | How it recovers | Back to live (measured, 50 clients) |
|---|---|---|---|
| One Deribit connection drops | Nothing measurable | Only that connection reconnects and resubscribes (backoff 1 s → 10 s, reset once data flows); readiness tolerates a reconnect under 10 s | never degraded |
| Deribit connection open but silent | Prices freeze, age shown | 5 s without market data (heartbeats do not count) marks it dead and reconnects it | 1.5 s after the heal |
| Deribit fully down | Last prices, labelled with their age; status Stale → Down; readiness 503 within 10 s | Every connection retries forever; the first tick after recovery refreshes each option | 6.5 s after the heal |
| Deribit down when the backend starts | Site up, empty chain, readiness 503 | The instrument listing retries forever while HTTP serves; browsers get an empty snapshot so later updates apply cleanly | 7–9 s after the heal |
| Ticker and quote disagree or arrive out of order | Nothing | The quote with the newest exchange timestamp wins, never the latest arrival | n/a |
| Backend restart | A brief disconnect | Browsers reconnect with jittered backoff, see the new epoch, take one shared snapshot; HTTP polling meanwhile | 4.2 s from the kill |
| A slow browser | Only that browser | Bounded per-client queue; it sees a sequence gap and asks for a snapshot | others unaffected |
| TimescaleDB down (at start or later) | History charts only | The connection pool reconnects by itself; startup never waits on it | unit-tested |

These are measured, not assumed: `tools/chaos` puts a controllable relay between the backend and Deribit and runs
50 clients that follow the browser's exact reconnect, sequencing and resync rules, while injecting each failure. Its
first run found a real bug (after a 60 s blackout, an escalated backoff kept every client dark well after Deribit was
back), which is fixed, and two smaller ones fixed since. Across the run, 397,425 comparisons of client books against
each other and against fresh snapshots found 0 inconsistencies. Method and results: [tools/chaos/README.md](tools/chaos/README.md).

There is no Redis. With one backend process it only added a hop, a second drop point and a failure mode (a frozen
Redis delayed every batch by ~1.6 s and failed the health check in an earlier study), so it was removed. If the
service ever runs several backends, each subscribes to Deribit directly: the source is public market data, so no
shared bus is needed.

Known limits: one host, and no off-box database backup yet.

## Quantitative work

### Black-76 Greeks and the surface (`internal/compute`)

Deribit prices options off the future with zero discounting, so Greeks use Black-76 on each expiry's forward. That
forward arrives with every ticker, and Greeks and bid/ask IV are re-derived against the forward of the same update. Theta is capped at the
option's value, as Deribit does.

Against Deribit's ticker:
- the median error is < 0.1% for delta, vega and theta;
- bid/ask IV, solved by bisection from quoted prices, matches to a median of ~0.05 vol points.

The Volatility page fits SVI per expiry and flags Gatheral butterfly-arbitrage violations. These fits are
display-side and are not yet constrained across expiries.

### Bates pricer (`internal/pricing`)

```
dS/S = (r − λk_J) dt + √v dW^S + (e^J − 1) dN
dv   = κ(θ − v) dt + σ_v √v dW^v
```

Options are priced with the **COS method** (Fang & Oosterlee, 2008). One `Slice` per expiry evaluates the
characteristic function once and prices every strike from it.

- The characteristic function uses the **"little Heston trap"** form (Albrecher et al., 2007) for stable complex-log
  branches, with the jump factor `exp(λτ(e^{iuμ_J − σ_J²u²/2} − 1))`.
- Truncation is **cumulant-based**: `[a,b] = c₁ ± L√(c₂ + √c₄)` with `L = 10`. The cumulants come from finite
  differences of `ln φ` at 0.
- The **OTM side is priced directly**, the other side by put-call parity.

Tests (`internal/pricing/pricing_test.go`):

| Check | Result |
|---|---|
| Fang–Oosterlee Heston reference price 5.785155450 | matched to < 1e-5 for N ≥ 256 (2.3e-5 at N = 160) |
| Black-Scholes and Merton limits | within 1e-4 relative |
| Put-call parity | holds to 1e-8 |
| Strike shape | prices monotone and convex in strike |
| N = 128 (used in calibration) vs N = 2048 | within 0.05 vol points |

### Calibration (`internal/model`)

**Fit set.** Every 60 s each underlying is refitted on OTM quotes that meet all of these:
- both a bid and an ask;
- open interest > 0;
- expiry ≥ 7 days;
- |delta| in [0.05, 0.5].

**Objective and optimiser.**
- The objective is a vega-weighted IV error.
- The optimiser is a **bounded Nelder-Mead** in a unit-box parameterisation: up to 5 restarts, warm-started from the
  previous fit.
- A hard 3 s wall-time cap is checked on every objective evaluation; a 500 ms budget test returns within ~8 ms of it.
- Feller is a soft penalty, not a hard constraint, because crypto surfaces usually fit best with `2κθ < σ_v²`.
- The result is swapped in through an `atomic.Pointer`, so readers never wait on a refit.

On live Deribit data (17 Nov 2026):

| | Fit points | RMSE (vol pts) | Warm refit |
|---|---|---|---|
| BTC | 120 | 0.54 | 0.1–0.4 s |
| ETH | 77 | 0.95 | 0.1–0.4 s |

Honest notes:
- **Short expiries.** Fitting every expiry ≥ 2 days gave RMSE 1.67 / 3.24, with parameters pinned at their bounds:
  one Bates parameter set cannot fit sub-week smiles. Restricting the fit to ≥ 7 days fixed it.
- **Bounds.** Tightening the bounds (σ_v ≤ 3, λ ≤ 10, κ ≤ 8) trades a little RMSE for plausible parameters. **σ_v
  still sits at its bound**, so read the fit as a smooth, arbitrage-aware smile interpolator rather than an estimate of
  the true dynamics.
- **Synthetic recovery.** A synthetic-recovery test recovers all 8 parameters with RMSE ~0.001 vol pt (~1.1 s cold).

`GET /api/model/{BTC|ETH}` returns two things:
- **Fit summary:** `params`, `rmse_vol_pts`, `n`, `min_days`, `fitted_at` and `duration_ms`.
- **Per instrument:** `model_iv`, `iv_residual`, `outside_quotes`, `model_delta` and `in_range`.

The endpoint answers 503 with `Retry-After` until the first fit lands. The UI draws the Bates curve on smiles and
reports per-expiry fit quality; it makes no rich/cheap call.

## Engineering

### Measuring it

Internal timers say how long the code took, not whether the user saw the right number. `tools/feedbench` answers the
second question: it subscribes to Deribit's own `quote.{instrument}` channel as ground truth and to the dashboard's
`/ws` stream as a browser would, on the same clock, and every 50 ms checks whether each displayed bid/ask is Deribit's
current one. Market activity alone moved the old design's error from 18% to 68% between runs, so the old and new builds
ran on the same server at the same time, five paired 60 s runs:

| | v2 (budget, 1 GB host) | v3 (real time) |
|---|---|---|
| Time a displayed bid/ask is wrong | 26.3% median (18–68%) | 0.26% median (0.14–0.91%) |
| Delay until a quote change is shown, p50 / p90 | 3.6–5.6 s / 7.4–10.2 s | 19–23 ms / 36–40 ms |
| Quote changes never shown | 40–71% | 0–0.3% |
| Options covered | ~1,140 | all ~2,200 |
| Backend CPU / memory | ~5% of a core / ~35 MB | ~35% of a core / ~30–45 MB |

Where v3's CPU goes (30 s pprof on the live feed): stream decoding 49% (JSON 26%, permessage-deflate 12%), Bates
calibration 38%, publishing 6%. The ~20 ms that remains is Deribit-to-server transit plus at most one 25 ms publish
floor.

### Cost-driven redesign (v2), kept for its history

v2 existed because the service then had to fit a 1 GB, $7/month host. It traded freshness for cost; v3 moved to an
8 GB host and undid that trade.

v1 subscribed to one `ticker.{instrument}.100ms` channel per contract and wrote every tick through Redis (write,
publish, read back), which needed a t3.small. v2 batches everything. Both ran on the same host, side by side, with live
Deribit data:

| | v1 (per tick) | v2 (batched) |
|---|---|---|
| Deribit subscriptions | ~1,300 channels | 4 channels + 1 REST call / 10 s per currency |
| Redis load | ~8,000 ops/s; AOF rewrote 2.3 TB to disk in 3 weeks | none: Redis is gone, the publisher feeds the hub in process |
| Backend CPU / memory | ~25% of a core / ~100 MB | < 1% / ~20 MB |
| Messages to each browser | hundreds per second | 1 per second (~28 KB/s compressed; ~437 B per option on the wire, down from ~646 B) |
| First-load JS + CSS (gzip) | ~280 KB JS (Plotly, Recharts) | ~146 KB JS + 19 KB CSS; no chart library, pages lazy-loaded |
| Hosting | EC2 t3.small + IPv4 + EBS ≈ $21/mo | Lightsail 1 GB ≈ $7/mo |

The trade-off: bid/ask, volume and open interest can be up to 10 s old instead of ~100 ms, and Greeks are computed
locally instead of read from the exchange. Mark price and IV still stream about once a second. The contract page reads
its bid/ask sizes straight from Deribit's public ticker, so the backend's budget doesn't grow.

### Hot-path techniques (measured on v1)

These numbers come from v1's per-tick pipeline, profiled with `pprof` on an i7-13700K against the live feed. They are
kept because the code they describe is still in use.

| Stage | Technique | Cost |
|---|---|---|
| JSON decode | `bytedance/sonic` into `*float64` fields: decode once, then dereference instead of re-parsing nested objects | ~2 µs |
| Instrument metadata | `sync.Map` filled at startup, then read-only, so concurrent reads take no lock | 9.1 ns sequential / 0.88 ns parallel, 0 allocs |
| Normal CDF | 10,000-entry `N(d)` table over [-5, +5] with linear interpolation, instead of `math.Erf` | ~6× faster; error 0.05% → 0.005% for ~5 ns |
| Metrics | Fixed-size ring buffer for percentiles with `sync.Pool` sort scratch, so the metrics path allocates nothing | 0 allocs |

**Honest latency accounting.** The dashboard first reported ~1.1 ms per message while `pprof` showed ~95 µs p99. Both
were real, but they measured different things. Of the 95 µs end to end, ~80 µs was queue wait and ~15 µs was parsing,
pricing and the cache write. Queue wait dominating is healthy for an async worker pool, because it means the workers are
idle, not backlogged. Calling it "processing latency" was misleading, so every stage is now timed separately and the
System page shows them apart.

```bash
go test -bench=InstrumentCacheLookup -benchmem ./internal/parser/
curl localhost:8080/api/metrics   # live percentiles, cache hit rates, pool depth
```

## Status

| Component | Status |
|---|---|
| Deribit ingestion (batched channels + REST), per-stage latency metrics | Live |
| Black-76 Greeks and bid/ask IV, computed locally | Live |
| IV surface: per-expiry SVI, heatmap, term structure, RR/BF | Live |
| Bates COS pricer, 60 s per-underlying calibration, `/api/model` | Live |
| In-process fan-out, TimescaleDB history with aggregates and retention | Live |
| Chain UI, contract page, multi-leg builder, hedge ideas, books | Live |
| Analytic Greeks from the COS engine | Not done: model delta is a finite difference |
| Arbitrage-free surface across expiries (SSVI) | Not done: per-expiry SVI only; the butterfly check is diagnostic |
| Term structure of Bates parameters | Not done: one parameter set per underlying, σ_v at its bound |

## Tech stack

| Layer | Choice | Why |
|---|---|---|
| Backend | Go 1.23 | Goroutines fit per-message work; GC pauses are tolerable once the hot path doesn't allocate |
| JSON | `bytedance/sonic` | SIMD decode; partial decode into pointer fields avoids re-parsing nested Greeks |
| Concurrency | `sync.RWMutex` store with a dirty set, `atomic` counters | At ~2 messages/s one writer is simpler and faster than a worker pool; readers get copies |
| Fan-out | In-process hub | One backend process, so the publisher hands each batch straight to the `/ws` hub; a restart re-bootstraps from the Deribit REST snapshot |
| History | TimescaleDB | Continuous aggregates compute 1 m / 15 m / 1 h rollups without a batch job |
| Frontend | React 19, TypeScript (strict), Vite 7, Tailwind v4, zustand | Every chart is hand-written SVG; the simulated workspace persists in localStorage |
| Infra | Docker multi-stage builds, Compose, nginx, Let's Encrypt | One host (4 vCPU, 8 GB) |

## Running it

### Frontend only (no backend needed)

The Vite dev server proxies `/api` and `/ws` to the live site, so the UI runs against real data immediately:

```bash
cd web
npm install
npm run dev          # http://localhost:5173
```

To point it at a local backend instead, run `DEV_BACKEND=http://localhost:8080 npm run dev`.

### Full stack

```bash
docker compose -f docker-compose.dev.yml up --build
```

This starts TimescaleDB (schema from `scripts/*.sql`), the Go backend with hot reload on `:8080`, and the
frontend on `:5173`.

The backend also runs on its own. `go run ./cmd/server` works with nothing else running: without TimescaleDB it only loses
history. To get history too:

```bash
docker compose -f docker-compose.dev.yml up -d timescaledb
TIMESCALEDB_URL='postgres://postgres:postgres@localhost:5432/crypto_options_db?sslmode=disable' go run ./cmd/server
```

### Tests

```bash
go test ./...                      # pricing references, calibration, store, wire format, handlers
cd web && npx tsc -b && npx eslint src
```

### Configuration

The backend reads its configuration from the environment; `.env.example` is the template.

| Variable | Default | Meaning |
|---|---|---|
| `TIMESCALEDB_URL` | unset | Postgres URL; unset disables history |
| `CURRENCIES` | `BTC,ETH` | Underlyings to track |
| `EXPIRY_MONTHS`, `MAX_STRIKE_DISTANCE` | `0`, `0` | Optional universe limits (expiries out to N months, strikes within a fraction of spot); 0 = everything listed |
| `FEED_SHARDS`, `UNIVERSE_REFRESH` | `4`, `10m` | Deribit connections the channels are split across; how often the instrument list is re-read |
| `PUBLISH_INTERVAL`, `PERSIST_INTERVAL` | `25ms`, `60s` | Minimum gap between diffs to browsers; write to TimescaleDB |
| `MODEL_INTERVAL`, `MODEL_MIN_DAYS` | `15s`, `7` | Bates refit cadence; shortest expiry in the fit |
| `HTTP_ADDR`, `DERIBIT_WS_URL` | `:8080`, Deribit | Listen address; a relay for failure injection |
| `ENABLE_PPROF` | off | Exposes `/debug/pprof/` |

### Deploying

`docker-compose.prod.yml` runs the whole stack behind nginx with Let's Encrypt certificates. It is sized for a 4 vCPU,
8 GB host (Postgres 1 GB shared buffers); at runtime the backend uses ~30–45 MB and Postgres a few hundred MB.
Schema changes for an existing database live in `scripts/migrations/` and are idempotent.

1. On a fresh Ubuntu 24.04+ machine with ports 80 and 443 open (Deribit has no IPv6 address, so the instance needs
   IPv4), run:

   ```bash
   curl -fsSLO https://raw.githubusercontent.com/runake25/option_analytics/main/scripts/setup-server.sh
   bash setup-server.sh
   ```

   This installs Docker, adds swap and clones the repository.
2. Create the environment file and fill in `DOMAIN`, `POSTGRES_PASSWORD` and `SSL_EMAIL`:

   ```bash
   cp .env.example .env
   ```

   Also set your domain in `nginx/nginx.conf`.
3. Point DNS at the instance, then issue certificates with `bash scripts/init-ssl.sh`.
4. Re-run `bash scripts/setup-server.sh` to build and start everything.
5. Add `scripts/renew-cert.sh` to cron for daily renewal checks.

## Repository layout

```
cmd/server/          wiring, configuration and HTTP routes
internal/feed        Deribit WebSocket + REST ingestion into the store
internal/state       the live chain in memory (RWMutex + dirty set)
internal/compute     Black-76, fast normal CDF, IV surface
internal/pricing     Bates characteristic function and COS pricer
internal/model       Bates calibration (bounded Nelder-Mead)
internal/live        batches store changes into one update per interval
internal/websocket   /ws hub: snapshot on connect, then diffs
internal/database    TimescaleDB pool and persistence worker
internal/metrics     latency percentiles, freshness, runtime stats
internal/api         REST handlers, including /api/model
scripts/             SQL schema, retention and aggregates (history: 2 d raw, 30 d 1-min, 365 d 15-min and hourly);
                     migrations/ for databases created before a change; server setup and TLS scripts
mcp/                 read-only MCP server: live surface and strategy pricing for AI clients
web/src/features/    one folder per page (chain, option, builder, vol, system, guide, settings)
web/src/lib, vol/, position/, hedge/   option maths, SVI, payoff and hedge engines in TypeScript
```

## License

[MIT](LICENSE). For education and information only: not investment advice, and not affiliated with or endorsed by
Deribit. Theoretical prices and Greeks are model outputs, not quotes.
