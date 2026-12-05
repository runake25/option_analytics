# Options Desk MCP server

A read-only, simulation-only [MCP](https://modelcontextprotocol.io) server for [Options Desk](https://optiondashboard.site).
It gives an AI client the live Deribit BTC and ETH option market and prices simulated strategies with the code behind the
site's Builder. For a strategy or an existing position it returns the numbers (legs, live prices, Greeks, P&L, max
profit and loss, breakevens, probability of profit), a PNG chart, and a link that opens the same book in the
[Builder](https://optiondashboard.site/builder).

![Payoff of a BTC iron condor: P&L at expiry and today, breakevens and spot marked](docs/payoff-iron-condor.png)

*`price_strategy` and `view_position` return this image after the numbers. These example images are drawn from live
Deribit data read through an Options Desk backend (`OD_API_URL=http://localhost:8080 npm run docs`), so they show the
market on the day they were generated. The other charts are in [docs/](docs).*

## Quick start

The public endpoint is `https://optiondashboard.site/mcp` (Streamable HTTP, no key).

**Claude Code**

```sh
claude mcp add --transport http options-desk https://optiondashboard.site/mcp
```

**Claude Desktop**: Settings, Connectors, Add custom connector, and paste the URL. For a client that only starts local
commands, bridge it with `mcp-remote` in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "options-desk": { "command": "npx", "args": ["-y", "mcp-remote", "https://optiondashboard.site/mcp"] }
  }
}
```

**Other clients that take a URL** (Cursor, VS Code, and similar), in their MCP JSON:

```json
{ "mcpServers": { "options-desk": { "url": "https://optiondashboard.site/mcp" } } }
```

**Local, over stdio.** This needs Node 22 and a checkout of the repo. It reads the public site's data unless
`OD_API_URL` points at a backend of your own:

```sh
cd mcp && npm ci && npm run build          # dist/server.mjs, one file with no runtime dependencies
node mcp/dist/server.mjs                   # from the repo root; OD_API_URL=http://localhost:8080 for a local backend
claude mcp add options-desk -- node /abs/path/to/mcp/dist/server.mjs
```

## Tools

| Tool | Returns | Example prompt |
| --- | --- | --- |
| `get_market_snapshot` | Per expiry: forward, ATM IV, 1σ move, 25Δ risk reversal and butterfly from mark IVs, open interest, put/call OI ratio, volume. | "How rich is BTC vol across expiries right now?" |
| `get_chain` | One expiry's chain near the money, in a strike range, or in full: bid, ask, mark IV, delta and OI on each side. | "Show the ETH 26 Mar chain between 2,000 and 3,000." |
| `get_vol_surface` | Per-expiry SVI fit, an IV grid by moneyness, the Bates fit, and a **PNG of the smiles** (market IV points and fitted curve for up to 4 expiries). | "Plot the BTC smile and say where the skew is steepest." |
| `get_implied_distribution` | Risk-neutral probability of settling below levels you give, the median and 1σ range, and a **PNG of the density**. | "What does the market imply for BTC on 25 Dec? How likely is a close under 50k?" |
| `price_strategy` | 1 to 8 legs: net premium, fees, max profit and loss, breakevens, PoP, Greeks, payoff curve, spot/IV scenario grid, per-leg prices, a **payoff PNG** and a **Builder link**. | "Price a BTC bear call spread, short 30-delta and long 15-delta calls, 0.1 contracts." |
| `view_position` | An existing position, from a Builder share link or legs: everything `price_strategy` returns, plus unrealised P&L per leg and in total against live prices when the link has entry prices. | "Here is my Builder link: ... How is it doing?" |
| `get_history` | Mark price and mark IV of one option over 4h, 24h or 7d, and a **line chart PNG**. Needs the backend's history store. | "Chart the last 24 hours of BTC-25DEC26-60000-C." |

Reference expiry: the first one at least 7 days out (`reference_expiry_code` in `get_market_snapshot`). Summaries
quote it, and `get_chain` and `get_implied_distribution` use it when no expiry is given.

### Example prompts

1. **Position, graph and link.** "Build a BTC iron condor on the 25 Dec expiry: short the 16-delta put and call, long
   the 5-delta wings, 0.1 contracts. Show the payoff chart, the breakevens and the probability of profit, and give me
   the Builder link."
2. **Check an existing position.** "Here is my book: `https://optiondashboard.site/builder?share=...`. What are the
   legs worth now against what I paid, where do I break even at expiry, and what is my delta and theta?" The model
   calls `view_position`; the entry prices in the link give the P&L per leg.
3. **Read the market, then act on it.** "Compare the BTC smile for the next few expiries. Is the downside skew rich?
   If so, price a risk reversal that sells the puts and buys the calls at the reference expiry, with the chart and the
   Builder link."

## Results

A `price_strategy` option leg gives either `strike` (USD) or `delta`, the signed mark delta to pick the strike by:
`-0.16` is the 16-delta put. The server picks the listed strike whose mark delta is nearest, skips floor quotes, and
echoes the pick in `legs[].strike`, `legs[].delta` and `legs[].target_delta`. An `underlying` leg is the coin bought or
sold at the Deribit index with the perpetual's taker fee, as the Builder values it. `net_premium_usd` counts option
legs only, so the summary quotes the option premium and the coins separately.

`pop_prob` reads the first expiry's SVI smile, so the skew is in it (`pop_method: "svi"`). `pop_flat_prob` is the
flat-vol lognormal that the Builder page shows today. On a skewed smile the two can differ by 10 points or more. When
the expiry has no arbitrage-free SVI fit, `pop_prob` is the flat value, `pop_method` is `"flat_lognormal"`, and a
`distribution_lognormal_fallback` warning names the expiry.

`view_position` takes `link` (a Builder URL, a `share=...` query or the bare payload) or `underlying` and `legs`, not
both. It decodes the link with the site's own decoder (`web/src/features/builder/share.ts`). `unrealised_pnl_usd` is
`side × size × (close price − entry price)` before fees, summed over the legs, where the close price is the live mark
(`pricing: "mark"`, the default) or the bid for a long and the ask for a short (`"market"`). It is `null`, with a
`no_entry_prices` warning, unless the link carries an entry price for every leg. Legs given directly have no entry
prices. An option in the link that has expired or is no longer listed is an `unknown_instrument` error that names it.

Every result is one envelope: `ok`, `tool`, `as_of`, `source`, `underlying`, `index_usd`, a one-line `summary`,
`data`, `warnings` and, for `price_strategy` and `view_position`, `links.builder`. It arrives as text and as
`structuredContent`; tools with a chart add an MCP `image` block (`image/png`, 960 × 540, white background) after the
text. Each tool publishes its output schema. Every number's key names its unit (`_usd`, `_iv` as a decimal, `_prob`,
`_vol_pts`, `_days`, `_per_usd`, and others). Inputs are strict: an unknown key is an error that names the key. A
failure is an `isError` result whose text is `{ ok: false, tool, error: { code, message, valid?, legs? } }`. `valid`
lists what would have worked: the nearest listed strikes, the listed expiries, or the nearest valid sizes. When more
than one leg of a book fails, `legs` lists every failing leg, and the top-level fields repeat the first.
`get_history` fails with `history_unavailable` when the backend has no history store (HTTP 404 or 503, or no answer).

The charts are drawn by a small SVG module (`src/chart/`) and rasterized with
[`@resvg/resvg-wasm`](https://github.com/yisibl/resvg-js). The WASM module and a 32 KB subset of DejaVu Sans are
inlined into `dist/server.mjs`, so stdio, `--http` and the Docker image need no files beside it. The checks compare each
chart's plotted breakevens, extremes, markers and area with the numbers in the tool's result.

## Run it

```sh
npm ci && node build.mjs        # dist/server.mjs, one file with no runtime dependencies
node dist/server.mjs            # stdio
node dist/server.mjs --http     # stateless Streamable HTTP: POST /mcp, GET /health
node scripts/call.mjs list      # call tools from a terminal; see the header of the script, MCP_URL and PNG_DIR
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

Docker, built from the repo root:

```sh
docker build -f mcp/Dockerfile -t options-desk-mcp .
docker run -i --rm options-desk-mcp                    # stdio
docker run --rm -p 8090:8090 options-desk-mcp --http   # HTTP
```

## Limits

- **Read-only and simulated.** It reads `/api/options`, `/api/index-prices`, `/api/model/{BTC,ETH}` and, for
  `get_history`, `/api/history/{instrument}`, and nothing else. It holds no exchange keys, has no order path, and
  never fetches a URL taken from a tool argument. Nothing is sent to an exchange, and the server tells the model never
  to call a result an order, fill or position.
- **Prices** are what the Builder would show: buys at the ask, sells at the bid, or mark prices on request. Fees are
  Deribit fee estimates. Entry prices in a Builder link are simulated entries, not fills.
- **Freshness.** A backend read is shared for 1.5 s. Quotes older than 60 s carry a `stale_quotes` warning. If the
  backend stops answering, the last read is served for up to 5 minutes, then calls fail with `upstream_unavailable`.
  After a failed read, the server waits 5 s before it asks the backend again.
- **Rate limits on the public endpoint** (`nginx/nginx.conf`): 5 requests a second per IP with a burst of 10, 4
  concurrent connections per IP, and a 64 KB request body; beyond that nginx answers 429. History queries share the
  backend's `/api/` limit of 100 requests a second.
- **History** depends on the backend's TimescaleDB. Without it `get_history` returns `history_unavailable` and the
  other tools are unaffected.
- A book is at most 8 legs on one underlying, with at most 100 contracts a leg.

## Checks

```sh
npm run typecheck
npm run check                                     # fixture checks, no network
node scripts/audit-transport.mjs                  # HTTP and stdio behaviour of the built server
OD_API_URL=http://localhost:8080 npm run docs     # regenerate docs/*.png from a live backend
OD_API_URL=http://backend:8080 node scripts/smoke.mjs   # live, over stdio and HTTP
```

The fixture checks cover the SVI density against a finite-difference digital, the market cache, book resolution and
the Builder link round trip through the site's own decoder (`parseBuilderLink` against `builderLink` and
`decodeSharedBook`), strikes picked by delta, `view_position` P&L recomputed from the quotes, `get_history` against a
fake backend (200, 400, 404, 500, 503, refused, malformed, empty), the charts against the numbers they draw (PNG
signature, size, breakevens, max profit and loss, ATM IV, density area), and every tool's schema, units, token budget
and parity with the Builder to the cent. They also check `pop_prob` against the SVI probability of the profit region
read at the breakevens. `node build.mjs` fails if the bundle reaches React, the store, a hook or `api.ts`: the server
imports the site's maths, never its UI.
