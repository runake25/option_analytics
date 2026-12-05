# Findings: seam `pricing` (internal/pricing, internal/model, internal/compute)

Run all findings (every one fails today; the pre-existing tests all pass):

    go test -race -count=1 -run 'TestAuditPricing' ./internal/pricing/... ./internal/model/... ./internal/compute/...

Run one: `go test -count=1 -run '^TestAuditPricing14' ./internal/compute/`

| ID | Severity | File | Summary | Test |
|---|---|---|---|---|
| pricing-01 | edge | pricing/slice.go:22-52,60 | `NewSlice` accepts params whose COS price leaves [intrinsic, F] | `TestAuditPricing01PriceWithinArbitrageBounds` |
| pricing-02 | edge | pricing/slice.go:60-72 | NaN F or K prices a put at 0, a call at NaN | `TestAuditPricing02PriceNaNInputs` |
| pricing-03 | latent | model/optimize.go:56 | `nelderMead` exceeds `maxEvals` by up to n+2 | `TestAuditPricing03NelderMeadHonoursMaxEvals` |
| pricing-04 | edge | model/calibrate.go:162-198 | expired ctx publishes the unfitted start vector as a calibration | `TestAuditPricing04ExpiredContextPublishesUnfittedModel` |
| pricing-05 | edge | model/calibrate.go:169,232-284 | an expiry with no OTM points still counts as a group | `TestAuditPricing05BuildSetCountsExpiryWithoutPoints` |
| pricing-06 | latent | compute/blackscholes_fast.go:108-125 | discount cache returns the first caller's `exp(-rT)` forever | `TestAuditPricing06DiscountCacheStaleTimeToExpiry` |
| pricing-07 | latent | compute/blackscholes_fast.go:133-146,166-181 | zero-vol branch ignores discounting; put goes negative | `TestAuditPricing07FastBlackScholesZeroVolLimit` |
| pricing-08 | wrong-number | compute/blackscholes_fast.go:47-76 | lookup table clamps the lower tail to 0; NaN returns N(-5) | `TestAuditPricing08LookupTableTails` |
| pricing-09 | edge | compute/black76.go:33-35 | Greeks are all 0 at sigma=0 or T=0 while Black76 prices intrinsic | `TestAuditPricing09GreeksDegenerateLimits` |
| pricing-10 | edge | compute/black76.go:58-62 | `ImpliedVol` returns 0.001 for NaN inputs | `TestAuditPricing10ImpliedVolNaNInputs` |
| pricing-11 | edge | compute/black76.go:65-81 | `ImpliedVol` floors true IV below 0.001 to 0.001 | `TestAuditPricing11ImpliedVolBelowFloor` |
| pricing-12 | edge | compute/ivsurface.go:123,658 | NaN IV is stored; the surface response then cannot be JSON-encoded | `TestAuditPricing12UpdateIVAcceptsNaN` |
| pricing-13 | edge | compute/ivsurface.go:181 | grid cache key rounds `minDays`/`maxDays` to integers, moneyness to 0.01 | `TestAuditPricing13GridCacheKeyCollision` |
| pricing-14 | wrong-number | compute/ivsurface.go:654 | surface "spot" is the last option's per-expiry forward | `TestAuditPricing14RebuildSpotDependsOnOrder` |
| pricing-15 | latent | compute/ivsurface.go:38-39,49 | expiry map key includes the `time.Location` pointer | `TestAuditPricing15ExpiryKeyIgnoresLocation` |

## Details

### pricing-01 (edge) COS price outside the no-arbitrage bounds
- Input: `Params{V0:.404,Kappa:1.4,Theta:.116,Sigma:1.97,Rho:.197,Lambda:1.84,MuJ:.475,SigmaJ:.739}`, tau=1, `DefaultConfig()`, F=60000. All values are inside the calibrator's bounds (`lo`/`hi` in model/calibrate.go:225-226) and pass `Validate`. Second case: `Params{V0:.5,Kappa:1,Theta:.5,Sigma:2,Rho:-.9,Lambda:5,MuJ:-.5,SigmaJ:.5}`, tau=.25, `Config{N:128,L:10}` (the calibrator's own config).
- Wrong: ATM call = -7786 USD at N=256 (N=1024, same range: 37709.95). The test finds a violation of 1.8e4 USD (case 1, K=180000 put) and 1.5e5 USD (case 2, K=180000 call). Right: 0 <= value and max(F-K,0) <= C <= F, max(K-F,0) <= P <= K (model-free; Merton 1973). Cumulant range here is a=-20.3, b=17.7, so exp(b)=4.6e7 multiplies the cosine series' roundoff and truncation error.
- Impact: `NewSlice` returns nil error for such a triple, so the failure is silent. The calibrator mostly self-protects (`solveIV` returns 0 outside the bounds, so the loss is large), but a violation inside the bounds still yields a wrong model IV. A random sample of 400 in-bound parameter sets at N=128 gave 21 (5%) with a bound violation.
- Fix direction (not applied): reject in `NewSlice`, for example by checking the martingale `sum` or the bounds at a probe strike.

### pricing-02 (edge) NaN input priced as 0
- `Price(NaN, 60000, false)` and `Price(60000, NaN, false)` return 0; the call returns NaN. Cause: `otmCall := K >= F` is false for NaN, so the put is the direct leg and `otm` returns 0 through `!(c < d)`.
- Right: NaN for both, so callers' `IsNaN` guards (calibrate.go:339, 409) see it.

### pricing-03 (latent) maxEvals overshoot
- `nelderMead(f, x0 (n=8), 0.15, farFuture, 10)` makes 11 evaluations; maxEvals 12, 20, 30, 50, 200 give 13, 21, 31, 51, 201. The doc comment says it stops after `maxEvals`. Production passes `1<<30`, so unreachable today.

### pricing-04 (edge) unfitted model published
- `Calibrate` with `context.WithDeadline(past)` and a valid chain returns `(res, nil)` and stores it in `Latest`, with `res.Params` equal to the start vector (RMSE 1.42 vol pts on the synthetic chain; no optimiser step ran, the loop at calibrate.go:188 is skipped). The wall-time cap path therefore degrades to "publish a guess" rather than "skip this round". A warm start would republish the old parameters as fresh, with a new `FittedAt`.
- Right: return `ctx.Err()` and leave `Latest` untouched.

### pricing-05 (edge) group without points counts toward the two-expiry check
- First pass in `buildSet` (calibrate.go:232-258) registers an expiry for any usable option with `otmDelta >= 0.05`, on either side. The second pass keeps only the OTM side. An expiry quoted only ITM (all calls below the forward, no puts) yields a group with zero points. Test removes the OTM side of one of the 6 expiries: 6 groups, group 3 has no point. `len(groups) < 2` at calibrate.go:169 then passes with a single populated expiry, and the fit has no term structure. Also wastes a COS slice per loss call.

### pricing-06 (latent: no production caller) discount cache ignores T
- `dc.Get(exp, 0.05, 1.0)` then `dc.Get(exp, 0.05, 0.5)` returns 0.951229 (e^-0.05), want e^-0.025 = 0.975310. `dc.Get(exp, r, 0)` after a cached entry returns 0.951229, want 1. The key is (expiry, rate); the cached value depends on T.

### pricing-07 (latent) zero-vol branch
- `FastBlackScholesCall(S=100,K=100,expiry=+1y,r=.05,sigma=0)` = 0, the sigma->0+ limit is S - K e^-rT = 4.877. `FastBlackScholesPut(110,100,+1y,.05,0)` = -4.877 (put = call - S + K e^-rT with an undiscounted call). Price can never be negative.

### pricing-08 (wrong-number, edge tail) lookup table
- `Lookup(-5)` = 0, N(-5) = 2.87e-7; `Lookup(-6)` = 0 vs 9.87e-10 (relative error 100%). `Lookup(NaN)` returns 2.87e-7 (`int(NaN)` is negative so it returns `table[0]`). Used by internal/api/history.go:369-376 for the historical theoretical price: deep OTM legs (d1 <= -5) collapse to 0 and `price_deviation` is dropped.

### pricing-09 (edge) Greeks at the degenerate limits
- `Black76Greeks(110,100,T=0.1,sigma=0,call)` = delta 0; same for T=0 and for the ITM put (want +-1). `Black76` for the same inputs returns intrinsic 10, so price and delta disagree. Callers: state/store.go:179 and :339 run this for an option with MarkIV 0 or T <= 0.

### pricing-10 (edge) NaN IV inputs
- `ImpliedVol(NaN, 60000, 65000, .1, true)` = 0.0010000 (also NaN F, K, T). Every `<= 0` guard is false for NaN and the bisection takes the `hi = mid` branch each time. Doc says 0 for "no information". `model.rmse` (calibrate.go:365-367) has no NaN guard before it.

### pricing-11 (edge) IV below the 0.001 floor
- ATM, F=60000, T=7/365, price = Black76(sigma=0.0005) = 1.657 USD: `ImpliedVol` returns 0.0010000 (2x). Right: 0.0005, or 0 (no information). Deep-ITM bid/ask within one tick of intrinsic hit the same path in `quoteIVLocked`.

### pricing-12 (edge) NaN IV accepted
- `UpdateIV(95, exp, NaN, "call", 100)`: `iv <= 0 || iv > 500` is false for NaN. `RebuildFromCache` has the same check (ivsurface.go:658). `json.Marshal(GetAllPoints())` then fails with `json: unsupported value: NaN`; the handler's sonic encoder refuses it the same way, so one NaN `MarkIV` makes `/api/iv-surface/{u}` return 500 for every client.

### pricing-13 (edge) grid cache key collision
- Key `"%d_%.2f_%.2f_%.0f_%.0f"`. Surface with expiries at 7.3, 30, 60 days. `GetInterpolatedGrid(10,.5,1.5,7.2,365)` then `(…,7.4,365)` within 5 s: the second call returns the first grid, including a point at 7.30 days although minDays=7.4. `min_days`/`max_days` are free floats in the handler (handlers.go:231). In production `RebuildFromCache` clears the cache first, so only interleaved concurrent requests collide; the cache contract is still wrong.

### pricing-14 (wrong-number) surface spot is an arbitrary forward
- `RebuildFromCache` assigns `SpotPrice = opt.UnderlyingPrice` per option, last one wins (ivsurface.go:654). `UnderlyingPrice` is the per-expiry forward (state/store.go:202 = spot x basis). Options `[near(fwd 100), far(fwd 110)]` give SpotPrice 110, reversed give 100. In production the input is sorted by instrument name, so the denominator of every `moneyness` and of the min/max moneyness filter is the forward of whichever expiry sorts last (a far-dated one, several % above spot), and jumps when the listing changes. Right: independent of order, and a spot/near-forward value (the index price).

### pricing-15 (latent) expiry key and Location
- `time.Time` as map key compares `loc`. The same instant in UTC and in `FixedZone` gives 2 entries in `Expirations` for one expiry. Today every expiry comes from `parser.parseExpirationTime` (UTC), so unreachable until a second source is added.

## Checked and fine
- Bates CF (`LogCF`): `E[exp(X)] = 1` (martingale) to 0 error for tau 1e-4..5 including extreme params; little-trap form has no branch jump; jump compensator correct. Cumulants by finite differences match the derivation (c1, c2, c4 combinatorics checked).
- COS: matches Black-76 to 1e-10..3e-6 F in the BS limit (tau 1e-4..5), Merton closed form to 4e-8..1.2e-7 F (lambda=2, jumps, tau 1d..1y), no monotonicity/negativity violations for the default params across 0.05F..5F; parity exact by construction; chi/psi formulas and the rotation recurrence correct; K<=0, K=0, F=0, tau 1e-9..30y fine for moderate params.
- `Slice.Delta`: in [0,1] for calls, `dc - dp = 1`, matches Black delta in the small-vol-of-vol limit.
- `Black76`: parity to 1e-10 USD; Greeks match central finite differences (delta, gamma, vega, theta to 1e-7 relative); Rho follows Deribit's BS-style convention (verified against the fixture). Negative prices of order -1e-12 USD appear deep OTM (roundoff of `0.5*(1+erf)`), not user visible.
- `ImpliedVol`: round trip over 1568 combinations (T 1e-5..3, moneyness 0.3..3, sigma 0.01..9, both sides) within 1e-4; returns 0 for price <= intrinsic or >= F/K.
- `solveIV` (Newton+bisection fallback) agrees with `compute.ImpliedVol`.
- `nelderMead`: reflect/expand/contract/shrink coefficients correct; deadline enforced per evaluation (past deadline: 1 evaluation); converges to a clamped boundary optimum; no race.
- Calibrator: units (percent/decimal, coin/USD, days/365) consistent; OTM selection by parity-symmetric delta correct; `InRange`/`OutsideQuotes` semantics match the doc; `score` ITM IV via parity equals the OTM IV at the same strike. N=128 vs N=8192 agree to 0.05 vol pts for the live-fitted BTC/ETH params whenever price >= 1e-5 F (wings below the Deribit tick differ, not listed).
- IVSurface: `go test -race` stress (rebuild, grid, update, stats, spot update from 6 goroutines) clean; interpolation (lerp, flat extrapolation, duplicate x) correct; `gridSize` 0/1/negative no panic.
- By design, not filed: grid cache is not invalidated by a single `UpdateIV` within the 5 s TTL (production rebuilds the cache on every request); the "<2 strikes or expiries" fallback returns unfiltered raw points.

## Suspected, not reproduced
- Fitted parameters often sit on the optimiser bounds (live snapshot: BTC `Sigma`=3.0, `Lambda`=10; ETH `Kappa`=8, `Sigma`=3). Likely a model-misspecification or bound-width choice, not a code bug; no assertion could be made against a reference.
- `GetBSLookupTable` / history.go uses 365.25 days per year while compute and model use 365 (state/store.go, calibrate.go). Different year bases are a convention mismatch in code outside this seam (history.go); no reference says which is right.
