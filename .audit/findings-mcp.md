# Findings: seam `mcp` (everything under `mcp/`)

Branch `audit/mcp`. Failing checks only, nothing fixed. Fixture: `mcp/testdata` (the 2026-12-04T05:32:38Z read in `mcp/src/testdata.ts`).

## How to run

```sh
cd mcp
node scripts/check.mjs src/audit.check.ts      # mcp-01..06, 11..13: prints FAIL lines, exit 1 (9 fail, 0 pass)
npm run build && node scripts/audit-transport.mjs   # mcp-07..10, 14: spawns dist/server.mjs on localhost (5 fail)
npm run check                                  # the existing checks stay green (audit.check.ts is not in CHECKS)
```

`audit.check.ts` is not added to `scripts/check.mjs` CHECKS: that runner stops at the first failing file. Add it last once the findings are fixed.

## Findings

| ID | Severity | One line | Test name |
| --- | --- | --- | --- |
| mcp-01 | wrong-number | `max_profit_usd` / `max_loss_usd` are read off a fixed 1200-point grid and miss a peak or valley at a strike: butterfly max profit understated by $92.90 (5.4%) | `mcp-01-extremum-grid-misses-kink` |
| mcp-02 | wrong-number | A single long call's breakeven is interpolated across the strike kink and can land below the strike (up to $190 off) | `mcp-02-breakeven-interpolated-across-kink` |
| mcp-03 | edge | An expiry past its 08:00 UTC settlement is still listed (negative `days`) and priceable when the read is older than the clock | `mcp-03-expired-expiry-still-listed-and-priceable` |
| mcp-04 | wrong-number | `forward_usd` for one expiry in one read differs between `get_vol_surface` (median) and the other three tools (first row) | `mcp-04-forward-differs-between-tools` |
| mcp-05 | edge | A floor-quote leg prints its mark IV in `price_strategy` while `get_chain` prints null for the same contract | `mcp-05-floor-quote-leg-prints-iv` |
| mcp-06 | edge | `round` ties go toward +Infinity: `usd(-0.125)` is -0.12 but `usd(0.125)` is 0.13 | `mcp-06-rounding-not-symmetric` |
| mcp-07 | edge | `GET ///` and `GET /\` return 500 "Internal error" and log a stack instead of 404 | `mcp-07-unparseable-request-target-is-500` |
| mcp-08 | edge | `HOST=` (set, empty) binds every interface and turns the Host check off | `mcp-08-empty-host-binds-all-interfaces` |
| mcp-09 | edge | The 64 KB cap on a body without Content-Length answers 413 only after the sender ends the stream | `mcp-09-body-cap-drains-whole-stream` |
| mcp-10 | edge | Stdio mode exits 2 on an invalid `PORT` it never uses | `mcp-10-stdio-rejects-unused-port` |
| mcp-11 | stale-or-lost-data | The last-good Bates fit survives a failed model request but is dropped when the backend answers 200 with an unparseable body | `mcp-11-bates-fit-dropped-on-unparseable-model` |
| mcp-12 | latent | A row with `underlying_price` 0 passes the schema and, if first in its expiry, sets that expiry's `forward_usd` to 0 | `mcp-12-zero-underlying-price-row-sets-forward` |
| mcp-13 | latent | One future-dated row timestamp sets `as_of` in the future and turns `stale_quotes` off for the whole read | `mcp-13-one-future-timestamp-hides-stale-quotes` |
| mcp-14 | edge | The Host check is case-sensitive: `Host: LOCALHOST:8090` gets 403 on a loopback bind | `mcp-14-host-check-is-case-sensitive` |

## Detail

**mcp-01** `web/src/position/model.ts:281,313-314` (`analyze`, reached from `mcp/src/book.ts:reportBook`). `maxProfit = max(atZero, ...ys)` and `maxLoss = min(...)` over `PAYOFF_SCAN` (log grid, 0.02 to 4 x spot, 1200 steps, about 0.44% per step). P&L is piecewise linear with kinks at the strikes, so the extremum at a strike is missed unless a grid point lands on it. The grid is anchored to the index, so the reported value also moves with every index tick while quotes are unchanged.
- Input: BTC 25DEC26, `pricing: "mark"`, long 1 call 50000, short 2 calls 52000, long 1 call 54000.
- Wrong: `max_profit_usd` 1643.33. Right: payoff at S = 52000 is (52000-50000) x 1 = 2000, so 2000 + net_premium_usd (-201.65) - fees_usd (62.12) = 1736.23.
- Input: long 1 call and 1 put at 52000. Wrong: `max_loss_usd` -7399.82. Right: both legs expire worthless at 52000, so loss = net_premium_usd - fees_usd = -7492.72.
- 3,416 single-leg books (every listed strike, both sides, both pricing modes, BTC and ETH) were checked against closed forms for premium, fees, max profit and max loss: all correct, because a single option's extremum is on a plateau. Only kinked extrema fail.
- Same root cause as the Builder page (shared code), so a fix there fixes both.

**mcp-02** `web/src/position/model.ts:316-321`. Breakevens are found by linear interpolation between adjacent grid points where the sign flips. For a cheap option the sign flip is in the cell that holds the strike kink, so the interpolated root sits between the grid point below the strike and the first grid point above it.
- Input: BTC 5DEC26 67000 call, long 0.1, `pricing: "market"`. Wrong: `breakevens_usd` [66821.84], below the strike where the call is worth 0 and the book loses its whole premium. Right: strike + (price_usd x size + fee_usd) / size = 67011.63 (closed form for a long call).
- 43 of 248 single long BTC calls with 1+ day to expiry are off by more than $0.25; worst $189.79. A bear call spread or any book whose breakeven shares a cell with a strike does the same.

**mcp-03** `mcp/src/tools/get_market_snapshot.ts:45`, `get_chain.ts:99`, `mcp/src/book.ts:resolveLeg`, `web/src/lib/options.ts:144` (`summarizeExpiries` has no `now`). `server.ts:call` takes `now = Date.now()` after `snapshot()`, which can be a read up to 5 minutes old (and `market.ts` keeps `frontExpiry` fixed at `fetchedAt`). Nothing drops an expiry whose settlement is at or before `now`.
- Input: fixture read at 05:32:38 UTC, call at 08:32 UTC the same day. Wrong: ETH `get_market_snapshot` lists 4DEC26 with `days: -0.02`; `get_chain` 4DEC26 answers; `price_strategy` prices a long 1600 call on it (max loss -1.59, `pop_prob` null). Right: an expired expiry is not listed and a leg on it is `unknown_expiry` (the tool contract: "Days to the 08:00 UTC settlement").

**mcp-04** `get_market_snapshot.ts:46`, `get_chain.ts:99`, `get_implied_distribution.ts:99` use `summary.forward` (`web/src/lib/options.ts:154`, `list[0].underlying_price`: the first row, so it depends on backend row order); `get_vol_surface.ts:69` uses the slice's forward (median over the rows, `web/src/vol/smile.ts:buildSlice`, cached by a key that rounds the median to whole dollars).
- Input: the fixture. BTC 5DEC26 `forward_usd`: 51666.06 (snapshot, chain, distribution) vs 51671.59 (surface). 10 of the 20 expiries (BTC and ETH, 10 listed each) differ between tools; BTC 26MAR27 differs by $1.90, 5DEC26 by $5.53.
- Right: one forward per expiry per read. The distribution's median and quantiles are computed from the slice forward but the same response prints the first-row forward.

**mcp-05** `price_strategy.ts:197` `iv(o.o.mark_iv)` vs `get_chain.ts:side` `iv(shownIv(o))`. `web/src/lib/options.ts:shownIv` is "the mark IV worth printing": null for a floor quote. `get_chain` documents "floor_quotes ... their IV prints null". The leg warning `floor_quote` is raised, but the number is still a 293.8% IV.
- Input: long BTC-4DEC26-40000-P (bid 0, ask 0.0001). Wrong: `legs[0].mark_iv` 2.938. Right: null, as `get_chain` prints for the same contract.

**mcp-06** `mcp/src/contract.ts:12` `Math.round(v * f) / f`. JS rounds ties toward +Infinity, so a symmetric credit and debit print different magnitudes. `round(-0.125, 2)` = -0.12 while `round(0.125, 2)` = 0.13; `round(-2.5, 0)` = -2 vs 3; `round(-0.25, 1)` = -0.2 vs 0.3. Right: half away from zero, the usual convention for money (`Intl.NumberFormat` and `toFixed` on the same value agree with it).

**mcp-07** `mcp/src/main.ts:80` `new URL(req.url, 'http://localhost')` throws `Invalid URL` for a request target such as `///` or `/\`, which Node's HTTP parser accepts. The async handler's catch turns it into a 500 JSON-RPC internal error and a stack on stderr. Right: 404 (or 400). Reproduction: `scripts/audit-transport.mjs`; by hand `printf 'GET /// HTTP/1.1\r\nHost: 127.0.0.1:8090\r\n\r\n' | nc 127.0.0.1 8090`.

**mcp-08** `main.ts:41` `env.HOST ?? '127.0.0.1'` accepts `''`; `listen(port, '')` binds the unspecified address (`listening on :PORT`, `ss` shows `*:PORT`), and `loopbackHosts('')` is null so `enableDnsRebindingProtection` is off. README: default `127.0.0.1`; the Host check is promised for loopback binds only, but an empty value is plausibly "unset" (`HOST: ${HOST}` in compose). Wrong: reachable on the machine's non-loopback address, `Host: evil.example` gets 200. Right: treat empty as the default.

**mcp-09** `main.ts:56-66` `readBody` keeps reading after `size > MAX_BODY` and rejects at `end`. With `Content-Length` the early 413 works (line 91); with chunked encoding the sender can stream until the 10 s `requestTimeout` and the 413 comes only then, while holding one of the 8 in-flight slots. Right: answer 413 and close once the cap is crossed. Reproduction sends 70,000 bytes in one chunk and keeps the stream open: no response in 1.5 s.

**mcp-10** `main.ts:39-40` validates `PORT` in `parseConfig` for every mode. `PORT=not-a-port node dist/server.mjs` (stdio) prints "PORT is not a port number" and exits 2. An MCP client that inherits an empty or odd `PORT` cannot start the stdio server. Right: validate only with `--http`.

**mcp-11** `market.ts:73` `json(...).then(parseModel, () => last?.fit ?? null)`: a rejected request keeps the last fit, but `parseModel` returning null (200 with a body that fails the schema) replaces it. `get_vol_surface` then says "No Bates fit yet" and adds `bates_unavailable`. Reproduction with `createMarket` and a fake fetch: fit loaded, clock +61 s, model endpoint down: fit kept (true); endpoint returns `{"unexpected":true}`: fit dropped (false).

**mcp-12** `market.ts:110-132` the row schema only needs `underlying_price` to be a number; `web/src/lib/options.ts:154` takes the expiry's forward from `list[0]`. Input: first BTC 25DEC26 row with `underlying_price: 0`, 0 rows dropped. Wrong: `get_market_snapshot` 25DEC26 `forward_usd` 0 (and `atm_iv` picks the strike nearest 0). Right: drop the row (a row without a forward cannot be quoted in USD: `bidUsd` is 0) or take a robust forward. Latent: the live backend does not emit it today.

**mcp-13** `market.ts:173` `asOf = max(timestamp)`; `contract.ts:toCallResult` warns when `now - asOf > 60 s`. Input: one row stamped 2099-01-01, the other 979 ten minutes old. Wrong: `as_of` 2099-01-01T00:00:00.000Z, warnings []. Right: `stale_quotes` present and `as_of` not after now. Latent: needs a bad timestamp from the backend.

**mcp-14** `main.ts:101` passes `allowedHosts` to the SDK, which compares the Host header byte for byte. Host names are case-insensitive (RFC 3986 3.2.2, RFC 9110 7.2). `Host: LOCALHOST:PORT` gets 403 on a loopback bind where `localhost:PORT` gets 200.

## Checked and fine

- Market cache (`market.ts`): single in-flight read shared by concurrent callers, TTL reuse, last-good serve on failure, 5 s backoff without a backend request, hard failure past 5 minutes, and failure inside the backoff past the stale limit: existing `market.check.ts` plus a read of every branch of `snapshot()`/`refresh()`/`lastRead`. `inflight` clears in `finally` on both outcomes. The backend returns 404 for an empty option list, so an empty read cannot replace a good one. An unavailable model (503) reads as null without failing the read.
- Input parsing: strict objects name unknown keys; call/put delta sign; exactly one of strike/delta; `toExpiryCode` for ISO dates, lowercase codes and a leading zero (`04DEC26`, `2026-12-04` both give `4DEC26`); impossible dates (`31FEB26`, `2026-13-45`) give `unknown_expiry` with the listed expiries; levels over $10M, strikes of 0, and more than 8 legs are rejected.
- Sweep of 3,986 tool calls over every strike x expiry x call/put x long/short x market/mark for BTC and ETH, plus `get_chain` (summary and full), `get_implied_distribution` (levels from 0.0001 to 1e7 at every expiry), `get_vol_surface` and `get_market_snapshot`: no throw, no `internal_error`, every result matches its published output schema, all numbers finite, all probabilities in [0,1] and non-decreasing in the level at 4 decimals.
- Single-leg closed forms (3,416 books): premium sign and size, fees, max profit and max loss for long/short calls and puts; unbounded flags for long calls and short calls.
- Delta picking: nearest mark delta wins, floor quotes skipped, sign checked; the fixture's 16-delta put is 40000 (delta -0.125) and no other put is within 0.05.
- Sizes: `checkSize` step, tolerance and suggestions (0.15 BTC gives [0.1, 0.2], 0.5 ETH gives [1], 99.95 BTC gives [99.9, 100]); duplicate-leg and underlying-only books are refused.
- Builder link round trip through `decodeSharedBook`; `cleanName` strips markup, bidi/zero-width controls and cuts at 40 code points; name `!!!` falls back to "BTC strategy".
- Output rounding helpers other than the tie rule (`iv`, `ivDiff`, `volPts`, `sig4`, `toDays`, `dollars` incl. `-0`, `-0.004`, 999.996).
- Bates fit: `atBound` bounds equal `internal/model/calibrate.go` `lo`/`hi`; unknown parameter names are dropped.
- HTTP transport: batch (including `[]` and `[1]`) gets 400; `null`, numbers, strings and `{}` get 400; empty body 400; notifications 202; GET/other methods 405 with `allow`; `/health`; `Content-Length` over 64 KB gets 413 without reading; Host check on loopback binds (lowercase host, with port); 8 in-flight cap and its release on close (smoke script).

## Suspected, not reproduced

- Tail of the SVI CDF is slightly non-monotone outside the quoted strikes (`belowProb`, `web/src/vol/density.ts`; the arbitrage check only covers the quoted range plus 0.1): worst drop 1.7e-5 at K = 1.65 x forward, flagged `extrapolated`. Invisible at the 4-decimal rounding the tool prints, so no failing check.
- `market.ts` stamps `fetchedAt` at the start of a read, so a backend that takes longer than the 1.5 s TTL to answer is never served from cache (each call starts a read). Single-flight still holds; this is latency, not a wrong value.
- `OD_API_URL` / `OD_SITE_URL` with a path prefix lose it (`new URL('/api/options', base)`). README documents origins only; not tested.
- Text `expiryLabel` (`web/src/lib/format.ts:84`) decides whether to append the year from the host's local clock; around 31 Dec the summary's "25 Dec" vs "25 Dec '27" can differ from the UTC year. Web seam.
