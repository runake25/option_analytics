<div align="center">

# Option Analytics

**A live dashboard and MCP server for every BTC and ETH option on Deribit.**

[![CI](https://github.com/runake25/option_analytics/actions/workflows/ci.yml/badge.svg)](https://github.com/runake25/option_analytics/actions/workflows/ci.yml)
[![Go](https://img.shields.io/badge/Go-1.23-00ADD8?logo=go&logoColor=white)](https://go.dev/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![MCP](https://img.shields.io/badge/MCP-server-8A2BE2)](mcp/README.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**[optiondashboard.site](https://optiondashboard.site)** · MCP endpoint `https://optiondashboard.site/mcp`

![The option chain, live](assets/chain.png)

</div>

## What it does

- **Live option chain.** All ~2,200 listed BTC and ETH options stream in real time, with Greeks and bid/ask
  implied volatility computed on the server.
- **Volatility surface.** A fitted smile per expiry, the term structure, and skew, refreshed continuously.
- **Strategy builder.** Build a multi-leg position from the chain or a template and see its payoff, risk, scenarios
  and hedge ideas. Positions are simulated, live in your browser, and can be shared as a link. Nothing is ever traded.
- **History.** Price and IV history for every contract, kept in TimescaleDB.
- **MCP server.** An AI assistant can use all of the above: read the market, price a strategy, check a position, and
  get charts back.

| Volatility | Builder |
|---|---|
| ![Volatility surface, smiles and term structure](assets/volatility.png) | ![A call spread in the Builder: payoff, risk and scenarios](assets/builder.png) |

## Use it from an AI assistant (MCP)

The [MCP](https://modelcontextprotocol.io) server is public, read-only and needs no key.

**Claude Code**

```sh
claude mcp add --transport http options-desk https://optiondashboard.site/mcp
```

**Claude Desktop.** Go to Settings → Connectors → Add custom connector and paste `https://optiondashboard.site/mcp`.

**Cursor, VS Code and other clients that take a URL**

```json
{ "mcpServers": { "options-desk": { "url": "https://optiondashboard.site/mcp" } } }
```

Then ask things like:

- *"How rich is BTC vol across expiries right now?"*
- *"Price a BTC call spread, long the 40-delta and short the 20-delta call for 18 Dec."*
- *"Here's my Builder link. How is the position doing?"*
- *"What does the market imply for ETH at the end of the month? How likely is a close under 2,000?"*

| Tool | What you get |
|---|---|
| `get_market_snapshot` | Each expiry at a glance: forward, ATM vol, expected move, skew, open interest |
| `get_chain` | One expiry's chain: bid, ask, IV, delta, open interest |
| `get_vol_surface` | Fitted smiles per expiry, with a chart |
| `get_implied_distribution` | The market-implied probability of settling below given prices, with a chart |
| `price_strategy` | Cost, max profit and loss, breakevens, Greeks, scenarios, a payoff chart and a Builder link |
| `view_position` | An existing position from a Builder link: everything above plus live P&L per leg |
| `get_history` | An option's price and IV over the last 4 h, 24 h or 7 d, with a chart |

Each chart comes back as a PNG drawn from live data:

| `price_strategy` / `view_position` | `get_vol_surface` | `get_implied_distribution` |
|---|---|---|
| ![Payoff chart](mcp/docs/payoff-iron-condor.png) | ![Smile chart](mcp/docs/vol-smile.png) | ![Distribution chart](mcp/docs/implied-distribution.png) |

To run it locally or self-host it, and for its limits, see [mcp/README.md](mcp/README.md).

## Architecture

```mermaid
flowchart LR
    D[("Deribit<br/>WebSocket + REST")] -->|"4 sharded connections<br/>~4,400 channels"| F

    subgraph B["Go backend: one process"]
        F[Feed] --> S["In-memory store<br/>Greeks + IV on every update"]
        S --> P["Publisher<br/>changes only, sequenced"]
        S --> M["Model fit<br/>every 15 s"]
        S --> W[History writer]
    end

    P -->|"WebSocket diffs"| UI["React web app"]
    S -->|REST| UI
    S -->|REST| MCP["MCP server<br/>(Node)"]
    W --> T[("TimescaleDB")]
    T -->|history| UI
    MCP --> AI["AI assistants"]
```

One Go process holds the whole option chain in memory. Every update from Deribit is priced on arrival, and only what
changed is pushed to browsers, usually within about 20 ms. Each message carries a sequence number, so a browser
can prove it missed nothing and asks for a fresh snapshot when it has. The MCP server reuses the web app's own
pricing code, so an assistant and the Builder always agree. nginx serves the site, the API, the WebSocket and `/mcp`
from a single host.

## Engineering

**Correctness, measured against the exchange.** A separate probe ([tools/feedbench](tools/feedbench)) compares the
bid/ask on screen with Deribit's own quote feed every 50 ms. The displayed quote is wrong 0.1–0.3% of the time,
mostly in the instant before an update lands. The previous design was wrong 26% of the time, 4–6 s behind.

**Self-recovery by design.** Every dependency has a failure mode, an automatic recovery, and a test or an injected
fault that proves it. [tools/chaos](tools/chaos/README.md) puts a controllable relay between the backend and Deribit,
breaks it in each of these ways, and drives 50 clients that follow the browser's reconnect rules:

| If… | What happens | Back to live |
|---|---|---|
| A Deribit connection drops | Only that connection reconnects; the others keep streaming | Users never notice |
| Deribit goes silent but stays connected | 5 s without data marks the connection dead and redials it | 1.5 s after Deribit resumes |
| Deribit is down entirely | Last prices stay on screen, labelled with their age; retries continue with capped backoff | 6.5 s after Deribit returns |
| Deribit is down when the backend starts | The site still serves; the backend keeps retrying | 7–9 s after Deribit returns |
| The backend restarts | Browsers reconnect with jitter and take a fresh snapshot | ~4 s |
| One browser is slow | Its own bounded queue drops old updates; nobody else is affected | Immediately |
| The database is down | Only history charts are missing; the connection pool reconnects by itself | When the database returns |

Across the run, 397,425 comparisons of client state against each other and against fresh snapshots found no
inconsistencies. `/health` reports whether the process can serve and `/health/ready` whether the data is fresh, so a
slow dependency never gets a healthy server restarted.

**Less is more.** Redis used to sit in the live path. With one backend process it only added a hop and a way to fail
(a frozen Redis delayed every update by ~1.6 s), so it was removed. If the service ever runs more than one backend,
each one subscribes to Deribit directly, because the source is public market data.

**Tests.** Go unit and race tests, web and MCP checks, and CI on every push. Each bug fixed during the audits was
first reproduced by a failing test.

## Tech stack

| | |
|---|---|
| Backend | Go 1.23, gorilla/websocket, sonic (JSON) |
| Database | TimescaleDB (PostgreSQL 16) with continuous aggregates and retention |
| Frontend | React 19, TypeScript, Vite, Tailwind CSS, zustand; charts are hand-written SVG |
| MCP server | TypeScript, Model Context Protocol SDK, resvg (WASM) for PNG charts |
| Infrastructure | Docker Compose, nginx, Let's Encrypt, GitHub Actions |

## Run it locally

**Frontend only.** It uses the live site's data, so nothing else is needed:

```sh
cd web && npm install && npm run dev      # http://localhost:5173
```

**Full stack**

```sh
docker compose -f docker-compose.dev.yml up --build
```

**Backend alone.** It works without a database; you only lose history:

```sh
go run ./cmd/server                       # :8080; point the frontend at it with DEV_BACKEND=http://localhost:8080
```

**Tests**

```sh
go test -race ./...
cd web && npm run check && npm run build
cd mcp && npm run check
```

Configuration is read from the environment. [.env.example](.env.example) lists every variable. For production,
`docker-compose.prod.yml` runs the whole stack behind nginx with TLS, and
[scripts/setup-server.sh](scripts/setup-server.sh) prepares a fresh Ubuntu host.

## License

[MIT](LICENSE). For education and information only: not investment advice, and not affiliated with Deribit.
