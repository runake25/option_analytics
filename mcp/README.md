# Options Desk MCP server

A read-only, simulation-only [MCP](https://modelcontextprotocol.io) server for [Options Desk](https://optiondashboard.site).
Any MCP client can read the live Deribit BTC and ETH option market and price simulated strategies. The numbers come
from the same code as the site's Builder, and every priced strategy returns a Builder link that opens the same book.

## Tools

| Tool | Returns |
| --- | --- |
| `get_market_snapshot` | Per expiry: forward, ATM IV, 1σ move, 25Δ risk reversal and butterfly from mark IVs (`rr25_mark_iv`, `bf25_mark_iv`), open interest, put/call OI ratio, volume. |
| `get_chain` | One expiry's chain near the money, in a strike range, or in full: bid, ask, mark IV, delta and OI on each side. |
| `get_vol_surface` | Per-expiry SVI fit (ATM, skew, fly, RMSE, butterfly-arbitrage flag), an IV grid by moneyness, and the backend's Bates fit. |
| `price_strategy` | 1 to 8 legs: net premium, fees, max profit and loss, breakevens, PoP, greeks, payoff curve, 9 × 5 spot/IV scenario grid, per-leg prices, Builder link. |
| `get_implied_distribution` | Risk-neutral probability of settling below given levels, the median, and the 1σ range (the 15.9% and 84.1% quantiles), read off the SVI smile. |

The reference expiry is the first one at least 7 days out (`reference_expiry_code` in `get_market_snapshot`).
Summaries quote it, and `get_chain` and `get_implied_distribution` use it when no expiry is given.

A `price_strategy` option leg gives either `strike` (USD) or `delta`, the signed mark delta to pick the strike by:
`-0.16` is the 16-delta put. The server picks the listed strike whose mark delta is nearest, skips floor quotes, and
echoes the pick in `legs[].strike`, `legs[].delta` and `legs[].target_delta`. An `underlying` leg is the coin bought or
sold at the Deribit index with the perpetual's taker fee, as the Builder values it. `net_premium_usd` counts option
legs only, so the summary quotes the option premium and the coins separately.

`pop_prob` reads the first expiry's SVI smile, so the skew is in it (`pop_method: "svi"`). `pop_flat_prob` is the
flat-vol lognormal that the Builder page shows today. On a skewed smile the two can differ by 10 points or more. When
the expiry has no arbitrage-free SVI fit, `pop_prob` is the flat value, `pop_method` is `"flat_lognormal"`, and a
`distribution_lognormal_fallback` warning names the expiry.

Every result is one envelope: `ok`, `tool`, `as_of`, `source`, `underlying`, `index_usd`, a one-line `summary`,
`data`, `warnings` and, for `price_strategy`, `links.builder`. Each tool publishes its output schema. Every number's
key names its unit (`_usd`, `_iv` as a decimal, `_prob`, `_vol_pts`, `_days`, `_per_usd`, and others). Inputs are
strict: an unknown key is an error that names the key. A failure is an `isError` result whose text is
`{ ok: false, tool, error: { code, message, valid?, legs? } }`. `valid` lists what would have worked: the nearest listed
strikes, the listed expiries, or the nearest valid sizes. When more than one leg of a book fails, `legs` lists every
failing leg, and the top-level fields repeat the first.

## Run it

```sh
npm ci && node build.mjs        # dist/server.mjs, one file with no runtime dependencies
node dist/server.mjs            # stdio
node dist/server.mjs --http     # stateless Streamable HTTP: POST /mcp, GET /health
```

| Variable | Default | |
| --- | --- | --- |
| `OD_API_URL` | `https://optiondashboard.site` | Options Desk backend to read |
| `OD_SITE_URL` | `https://optiondashboard.site` | Origin of Builder links |
| `PORT` | `8090` | HTTP port, with `--http` only |
| `HOST` | `127.0.0.1` | HTTP bind address, with `--http` only; the image sets `0.0.0.0` |

Over HTTP, each POST carries one JSON-RPC message, and a batch gets a 400. At most 8 requests run at once, and the
next one gets a 503 with `retry-after: 1`. On a loopback bind (`127.0.0.1`, `::1` or `localhost`), a request whose
`Host` header names another host gets a 403, so a web page cannot reach the server through DNS rebinding.

Claude Code:

```sh
claude mcp add options-desk -- node /abs/path/to/mcp/dist/server.mjs
claude mcp add --transport http options-desk http://localhost:8090/mcp
```

Claude Desktop, in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "options-desk": { "command": "node", "args": ["/abs/path/to/mcp/dist/server.mjs"] }
  }
}
```

For a deployed HTTP server, add its public `https://.../mcp` URL under Settings, Connectors, Add custom connector.

Docker, built from the repo root:

```sh
docker build -f mcp/Dockerfile -t options-desk-mcp .
docker run -i --rm options-desk-mcp                    # stdio
docker run --rm -p 8090:8090 options-desk-mcp --http   # HTTP
```

## Simulated only

- It reads three public Options Desk endpoints (`/api/options`, `/api/index-prices`, `/api/model/{BTC,ETH}`) and
  nothing else. It holds no exchange keys, has no order path, and never fetches a URL taken from a tool argument.
- Prices are what the Builder would show: buys at the ask, sells at the bid, or mark prices on request. Fees are
  Deribit fee estimates. Nothing is sent to an exchange, and the server tells the model never to call a result an
  order, fill or position.
- A backend read is shared for 1.5 s. Quotes older than 60 s carry a `stale_quotes` warning. If the backend stops
  answering, the last read is served for up to 5 minutes, then calls fail with `upstream_unavailable`. After a failed
  read, the server waits 5 s before it asks the backend again, so calls do not each wait out the 5 s timeout.

## Checks

```sh
npm run typecheck
npm run check                                     # fixture checks, no network
OD_API_URL=http://backend:8080 node scripts/smoke.mjs   # live, over stdio and HTTP
```

The fixture checks cover the SVI density against a finite-difference digital, the market cache, book resolution and
the Builder link round trip through the site's own decoder, strikes picked by delta, and every tool's schema, units,
token budget and parity with the Builder to the cent. They also check `pop_prob` against the SVI probability of the
profit region read at the breakevens. `node build.mjs` fails if the bundle reaches React, the store, a hook or `api.ts`: the
server imports the site's maths, never its UI.
