# Findings: webmath (web/src/lib, vol, position, hedge, store, builder/logic, chain derivations)

Run all (from `web/`, each prints PASS/FAIL per finding; every test below FAILS today):

    for f in src/position/model.check.ts src/hedge/strategies.check.ts src/lib/options.check.ts src/lib/format.check.ts src/features/chain/shared.check.ts src/vol/smile.check.ts; do
      npx esbuild $f --bundle --platform=node --outfile=/tmp/c.js --log-level=warning && node /tmp/c.js; done
    npx esbuild src/store/workspace.check.ts --bundle --platform=node --format=esm --outfile=/tmp/ws.mjs --log-level=warning && node /tmp/ws.mjs

Each test name starts with its finding ID. (Convention matches the repo's existing `*.check.ts` files; they are not wired into mcp/scripts/check.mjs.)

| ID | Severity | File:line | Summary |
|---|---|---|---|
| webmath-01 | wrong-number | position/model.ts:`analyze` breakeven loop (~L318) | Breakeven interpolated linearly across the call kink on the 1200-step log grid. Long 60,000 call @ $50: reports 59,998.55, true 60,056.25 (strike + premium + fee). Same as mcp-02. |
| webmath-02 | wrong-number | position/model.ts:`analyze` max/min (~L313) | Max profit/loss taken from grid samples, which step over the kink. Short 51,234 straddle @ $4,200: 4,066.79 vs 4,170.00; call butterfly: 3,069.70 vs 3,163.00. Same as mcp-01. |
| webmath-03 | wrong-number | position/model.ts:`analyze` PoP (~L343) | PoP of long 50,000 call @ $2,800 is 32.24% vs closed form 31.74% (P(S_T > BE) lognormal). Cause: a grid cell straddling the breakeven is counted wholesale by its midpoint P&L sign, plus the breakeven error of 01. |
| webmath-04 | edge | hedge/strategies.ts:`sizeOf` ~L200, hedge/common.ts:`roundQty` | qty 0.04 (or 0) on BTC gives legs of size 0 (roundQty rounds to 0 steps; the `q > 0` fallback is unreachable). Documented contract: "minimum order size if larger". Protective put from spotQty 0.04 also qty 0. |
| webmath-05 | wrong-number | hedge/strategies.ts:`butterfly` rationale ~L395 | Asymmetric-wing fallback (48k/50k/60k) still says the net debit "is the most you can lose" (and prints a negative debit); legs lose 6,779 above 60,000. |
| webmath-06 | edge | hedge/common.ts:`fmtUsd` | `fmtUsd(-0.4)` = "-$0", signed zero in every hedge rationale (repo's own money()/fixed() forbid it). |
| webmath-07 | wrong-number | lib/options.ts:`parseQuery` L238 | Query is split on commas before the `70,000` branch runs: "btc 70,000 call" gives strike 0 and text ["70"], matching any name containing 70. |
| webmath-08 | edge | lib/options.ts:`parseQuery`/`expiryMatches` | "dec26" parses as expiry "DEC26", but matching is `startsWith` on codes like `25DEC26`, so month+year finds nothing. |
| webmath-09 | wrong-number | lib/options.ts:`searchOptions` sort | Doc says exact strike first; distance is bucketed in 2% steps (`round(dist*50)`), so a 0.7%-away liquid strike outranks the exact one. |
| webmath-10 | edge | lib/expiry.ts:`parseExpiry` | 31FEB26 -> 3 Mar 2026, 0DEC26 -> 30 Nov, 32DEC26 -> 1 Jan: Date.UTC rolls over instead of rejecting. |
| webmath-11 | wrong-number | lib/format.ts:`money` | `money(NaN)` = "−Unlimited" (NaN > 0 is false), reads as an unbounded loss. |
| webmath-12 | edge | lib/format.ts:`pct` | `pct(NaN)` = "—%". |
| webmath-13 | edge | lib/format.ts:`compactQty` | 999.96 prints "1,000", 1000 prints "1K". |
| webmath-14 | edge | lib/format.ts:`moneyCompact` | Negative prints "$-1.5K" (ASCII hyphen after the $), unlike money()'s "−$1,500". |
| webmath-15 | edge | lib/format.ts:`dte`, `moneyCompact` | `dte(NaN)` = "NaNd", `moneyCompact(NaN)` = "$NaN". |
| webmath-16 | edge | features/chain/shared.ts:`volumeText` | 999.6 prints "$1000" not "$1.0K" (rounding crosses the K boundary). |
| webmath-17 | edge | features/chain/shared.ts:`expiryDate` | `toLocaleDateString('en-GB')` prints "25 Sept 2026" (ICU), while expiryLabel prints "25 Sep". Engine-dependent. |
| webmath-18 | edge | features/chain/shared.ts:`nearTheMoney` | Doc: an even count puts the extra row above the forward. Forward 100, rows 80..130, count 4 gives [80,90,100,110] (extra row below). |
| webmath-19 | stale-or-lost-data | store/workspace.ts persist config L~390 | `version: 1` with no `migrate`: any stored version != 1 is discarded ("couldn't be migrated") and overwritten on next write, wiping books and watchlist though sanitizePersisted could read them. Any future version bump or rollback loses user data. |
| webmath-20 | stale-or-lost-data | store/workspace.ts:`repriceEntries` | "Re-price at current quotes" while the feed is empty (page load/reconnect) strips every leg's entryPrice/entryAt and re-stamps nothing, so recorded cost basis is lost (undo exists, but silent). |
| webmath-21 | wrong-number | vol/smile.ts:`buildSlice` L~126 + vol/density.ts | `arb.ok` checks g(k) only on [kLo-0.1, kHi+0.1], but density.ts claims the CDF is monotone wherever the slice is a DensitySlice and analyze/quantile use it over 0.02x..4x spot. 7-day fixture (b=0.89, rho=-0.999): P(S<K) falls by 1.7e-3 near K=25,701 (-57%). Random sweep: 72 of 596 accepted slices non-monotone; worst drop 9.5e-2. Negative density feeds PoP and implied-distribution tools. |

## Checked and fine
- black76: matches Simpson-integrated reference to <1e-14 away from ATM; T<=0, sigma<=0, F/K<=0 handled. normCdf A&S 7.1.26 error ~7e-3 absolute on ATM 30d call price (2856.8907 vs 2856.8838), tolerable by the stated 1.5e-7 on erf scaled by F (not filed).
- hedge/greeks.ts black76Greeks vs finite differences (delta, gamma, vega per point, theta per day): within 1.3% worst relative, across F, moneyness, T 1d-1y, sigma 20-150%.
- hedge/hedges.ts recommendHedges: 500 random books (perp/spot legs, mixed expiries) produced no non-finite number, no non-positive option qty, no NaN in text.
- vol/svi.ts fitSvi: 300 random smiles: constraints (b>=0, |rho|<1, sigma>0, a+b sigma sqrt(1-rho^2)>=0) always hold, no NaN, w>=0 on inputs; returns null for <5 points. Flat vol recovers exactly; duplicate k handled.
- kForCallDelta matches closed form; belowProb with a flat smile equals the lognormal CDF (existing check) and stays in [0,1].
- sanitizeLegs/normalizeQty/combineLegs: duplicates, NaN, Infinity, overflow, flips, reductions behave as documented.
- valueBook: expired vs out-of-coverage legs, mixed-underlying books, empty quote set (`ready`).
- isPastExpiry boundary at exactly 08:00:00 UTC (true), 07:59:59 (false); expiryTime UTC.
- Covered call / protective put payoff extremes and breakevens with underlying leg (exact, no kink on the grid since breakevens are at grid-free closed forms there within 1 USD).
- csv.ts, fixed()/money() signed-zero handling, axisNum/niceTicks degenerate ranges, tenorTag, strikesWithin, expectedMove/ivAtDelta null handling.

## Suspected, not reproduced
- fitSvi quality on <10 points with extreme skew (rmse up to 5.5 vol pts in random sweep) is a fit-quality matter, not a defined-contract violation.
- SliceCache key rounds bid/ask IV to integers and vega to integers: a change below that threshold would not refit. Would need a wall-clock/identity test to show user-visible staleness; not built.
- quantile() returns 348.8 for p<=0 and p=NaN (bisection clamp), and 7.7M for p=1; unreachable from UI sliders (not filed).
