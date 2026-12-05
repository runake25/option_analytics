package compute

import (
	"encoding/json"
	"math"
	"testing"
	"time"

	"crypto-options-analytics/internal/types"
)

// Audit tests for the compute seam. Each test is named after its finding in
// .audit/findings-pricing.md and asserts the correct behaviour, so it fails
// today and passes once the finding is fixed.

// pricing-06: the discount factor cache is keyed by (expiry, rate) but stores
// exp(-r*T) for whatever T the first caller passed, so every later call with a
// different T (the same expiry a minute, a day or a month later) gets a stale
// factor, and an expired option (T <= 0) gets the cached factor instead of 1.
func TestAuditPricing06DiscountCacheStaleTimeToExpiry(t *testing.T) {
	exp := time.Unix(1893484800, 0)
	const r = 0.05
	t.Run("later call with smaller T", func(t *testing.T) {
		dc := &DiscountCache{}
		dc.Get(exp, r, 1.0)
		got, want := dc.Get(exp, r, 0.5), math.Exp(-r*0.5)
		if math.Abs(got-want) > 1e-12 {
			t.Errorf("Get(T=0.5) = %.9f, want exp(-0.05*0.5) = %.9f", got, want)
		}
	})
	t.Run("expired option", func(t *testing.T) {
		dc := &DiscountCache{}
		dc.Get(exp, r, 1.0)
		if got := dc.Get(exp, r, 0); got != 1 {
			t.Errorf("Get(T=0) = %.9f, want 1", got)
		}
	})
}

// pricing-07: with sigma <= 0 the call returns the undiscounted intrinsic
// max(S-K, 0) and the put follows by parity, so FastBlackScholes is
// discontinuous at sigma = 0 and the put goes negative. The sigma -> 0+ limit
// (reference: Black-Scholes, S*N(d1) - K*e^(-rT)*N(d2) with d1,d2 -> +-inf) is
// max(S - K*e^(-rT), 0) for the call and max(K*e^(-rT) - S, 0) for the put.
func TestAuditPricing07FastBlackScholesZeroVolLimit(t *testing.T) {
	exp := time.Now().Add(time.Duration(365.25 * 24 * float64(time.Hour)))
	const r, S, K = 0.05, 100.0, 100.0
	df := math.Exp(-r)
	if got, want := FastBlackScholesCall(S, K, exp, r, 0), S-K*df; math.Abs(got-want) > 1e-2 {
		t.Errorf("call at sigma=0 = %.6f, want %.6f (S - K*e^-rT)", got, want)
	}
	if got := FastBlackScholesPut(110, 100, exp, r, 0); got < 0 {
		t.Errorf("put at sigma=0, S=110, K=100 = %.6f, want 0 (price can never be negative)", got)
	}
}

// pricing-08: the lookup table clamps N(x) to exactly 0 for x <= -5, but
// N(-5) = 2.87e-7, so deep out-of-the-money theoretical prices in the history
// endpoint collapse to 0 and the deviation is dropped. A NaN input must also
// stay NaN rather than return N(-5).
func TestAuditPricing08LookupTableTails(t *testing.T) {
	tbl := GetBSLookupTable()
	for _, x := range []float64{-5, -5.5, -6} {
		want := 0.5 * math.Erfc(-x/math.Sqrt2)
		got := tbl.Lookup(x)
		if math.Abs(got-want)/want > 1e-3 {
			t.Errorf("Lookup(%v) = %g, want N(x) = %g", x, got, want)
		}
	}
	if got := tbl.Lookup(math.NaN()); !math.IsNaN(got) {
		t.Errorf("Lookup(NaN) = %g, want NaN", got)
	}
}

// pricing-09: Black76Greeks returns all zeros for sigma <= 0 or T <= 0 while
// Black76 returns the intrinsic value in the same cases, so an in-the-money
// option at zero vol is priced at intrinsic yet reported with delta 0. The
// limit sigma -> 0+ (and T -> 0+) of the delta is +-1 for in-the-money options.
func TestAuditPricing09GreeksDegenerateLimits(t *testing.T) {
	cases := []struct {
		name         string
		T, sigma     float64
		isCall       bool
		K, wantDelta float64
	}{
		{"ITM call sigma=0", 0.1, 0, true, 100, 1},
		{"ITM put sigma=0", 0.1, 0, false, 120, -1},
		{"ITM call T=0", 0, 0.5, true, 100, 1},
		{"ITM put T=0", 0, 0.5, false, 120, -1},
	}
	for _, c := range cases {
		g := Black76Greeks(110, c.K, c.T, c.sigma, c.isCall)
		if g.Delta != c.wantDelta {
			t.Errorf("%s: delta = %v, want %v (Black76 prices it at intrinsic %v)", c.name, g.Delta, c.wantDelta, Black76(110, c.K, c.T, c.sigma, c.isCall))
		}
	}
}

// pricing-10: ImpliedVol only rejects price <= 0 / F <= 0 etc., which are all
// false for NaN, so a NaN price, forward or maturity bisects to the lower
// bracket and comes back as 0.1% vol instead of the documented "no
// information" 0.
func TestAuditPricing10ImpliedVolNaNInputs(t *testing.T) {
	nan := math.NaN()
	cases := map[string]float64{
		"NaN price":    ImpliedVol(nan, 60000, 65000, 0.1, true),
		"NaN forward":  ImpliedVol(100, nan, 65000, 0.1, true),
		"NaN strike":   ImpliedVol(100, 60000, nan, 0.1, true),
		"NaN maturity": ImpliedVol(100, 60000, 65000, nan, true),
	}
	for name, got := range cases {
		if got != 0 {
			t.Errorf("%s: ImpliedVol = %v, want 0", name, got)
		}
	}
}

// pricing-11: a price between intrinsic and Black76(minVol) has a true implied
// vol below the 0.001 floor, yet the bisection returns ~0.001. ATM, T = 7d,
// price generated at sigma = 0.0005: the answer must be that sigma or 0 (no
// information), not double it.
func TestAuditPricing11ImpliedVolBelowFloor(t *testing.T) {
	const F, T, sigma = 60000.0, 7.0 / 365, 0.0005
	price := Black76(F, F, T, sigma, true)
	got := ImpliedVol(price, F, F, T, true)
	if got != 0 && math.Abs(got-sigma)/sigma > 0.01 {
		t.Errorf("ImpliedVol(Black76(sigma=%v)) = %v, want %v or 0", sigma, got, sigma)
	}
}

func surfaceWith(t *testing.T, spot float64, days []float64, strikes []float64) *IVSurface {
	t.Helper()
	s := NewIVSurface("BTC")
	now := time.Now()
	for di, d := range days {
		exp := now.Add(time.Duration(d * 24 * float64(time.Hour)))
		for ki, k := range strikes {
			for _, ty := range []string{"call", "put"} {
				s.UpdateIV(k, exp, 50+float64(ki)+float64(di), ty, spot)
			}
		}
	}
	return s
}

// pricing-12: UpdateIV stores NaN (NaN <= 0 and NaN > 500 are both false), and
// the next surface response cannot be JSON encoded, so one bad tick breaks the
// endpoint for every client.
func TestAuditPricing12UpdateIVAcceptsNaN(t *testing.T) {
	s := surfaceWith(t, 100, []float64{10, 20}, []float64{90, 100, 110})
	s.UpdateIV(95, time.Now().Add(240*time.Hour), math.NaN(), "call", 100)
	if _, err := json.Marshal(s.GetAllPoints()); err != nil {
		t.Errorf("surface response not encodable after a NaN IV update: %v", err)
	}
}

// pricing-13: the grid cache key formats minDays/maxDays with %.0f and the
// moneyness bounds with %.2f, so requests that differ by less than the
// rounding share one cache entry and the second caller gets the first
// caller's grid (for 5 s). minDays 7.2 and 7.4 both key as "7".
func TestAuditPricing13GridCacheKeyCollision(t *testing.T) {
	s := surfaceWith(t, 100, []float64{7.3, 30, 60}, []float64{90, 95, 100, 105, 110})
	first := s.GetInterpolatedGrid(10, 0.5, 1.5, 7.2, 365) // expiry at 7.3d is in range
	if len(first.Calls) == 0 {
		t.Fatal("setup: empty grid")
	}
	second := s.GetInterpolatedGrid(10, 0.5, 1.5, 7.4, 365) // expiry at 7.3d is out of range
	for _, p := range second.Calls {
		if p.DaysToExpiry < 7.4-0.01 {
			t.Fatalf("minDays=7.4 returned a point at %.2f days (served from the minDays=7.2 cache entry)", p.DaysToExpiry)
		}
	}
}

// pricing-14: RebuildFromCache sets SpotPrice to the UnderlyingPrice of the
// last option it iterates. Deribit's underlying_price is the per-expiry
// forward, so the surface "spot" (the denominator of every moneyness and of
// the moneyness filter) depends on the order of the input slice.
func TestAuditPricing14RebuildSpotDependsOnOrder(t *testing.T) {
	now := time.Now()
	mk := func(fwd float64, days int, k float64) *types.OptionState {
		return &types.OptionState{
			Underlying: "BTC", OptionType: "call", Strike: k, MarkIV: 50, UnderlyingPrice: fwd,
			ExpirationTime: now.Add(time.Duration(days) * 24 * time.Hour),
		}
	}
	near, far := mk(100, 7, 100), mk(110, 365, 100)
	a, b := NewIVSurfaceManager(), NewIVSurfaceManager()
	a.RebuildFromCache("BTC", []*types.OptionState{near, far})
	b.RebuildFromCache("BTC", []*types.OptionState{far, near})
	sa, sb := a.GetAllPoints("BTC").SpotPrice, b.GetAllPoints("BTC").SpotPrice
	if sa != sb {
		t.Errorf("SpotPrice depends on option order: %v vs %v", sa, sb)
	}
}

// pricing-15: expiry keys are time.Time map keys, which compare the Location
// pointer as well as the instant, so the same expiry given in UTC and in
// another zone becomes two expirations on the axis.
func TestAuditPricing15ExpiryKeyIgnoresLocation(t *testing.T) {
	s := NewIVSurface("BTC")
	utc := time.Date(2030, 1, 31, 8, 0, 0, 0, time.UTC)
	other := utc.In(time.FixedZone("X", 3600))
	if !utc.Equal(other) {
		t.Fatal("setup")
	}
	s.UpdateIV(100, utc, 50, "call", 100)
	s.UpdateIV(110, other, 51, "call", 100)
	if n := len(s.GetAllPoints().Calls); n != 2 {
		t.Fatalf("setup: %d points", n)
	}
	if len(s.Expirations) != 1 {
		t.Errorf("one instant produced %d expirations", len(s.Expirations))
	}
}
