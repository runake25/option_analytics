package compute

import (
	"math"
	"testing"
)

// the lookup table clamps N(x) to exactly 0 for x <= -5, but
// N(-5) = 2.87e-7, so deep out-of-the-money theoretical prices in the history
// endpoint collapse to 0 and the deviation is dropped. A NaN input must also
// stay NaN rather than return N(-5).
func TestLookupTableKeepsTailsAndNaN(t *testing.T) {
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

// Black76Greeks returns all zeros for sigma <= 0 or T <= 0 while
// Black76 returns the intrinsic value in the same cases, so an in-the-money
// option at zero vol is priced at intrinsic yet reported with delta 0. The
// limit sigma -> 0+ (and T -> 0+) of the delta is +-1 for in-the-money options.
func TestGreeksDegenerateLimitsMatchIntrinsicPricing(t *testing.T) {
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

// ImpliedVol only rejects price <= 0 / F <= 0 etc., which are all
// false for NaN, so a NaN price, forward or maturity bisects to the lower
// bracket and comes back as 0.1% vol instead of the documented "no
// information" 0.
func TestImpliedVolOfNaNInputsIsZero(t *testing.T) {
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

// a price between intrinsic and Black76(minVol) has a true implied
// vol below the 0.001 floor, yet the bisection returns ~0.001. ATM, T = 7d,
// price generated at sigma = 0.0005: the answer must be that sigma or 0 (no
// information), not double it.
func TestImpliedVolBelowFloorIsNotReportedAtTheFloor(t *testing.T) {
	const F, T, sigma = 60000.0, 7.0 / 365, 0.0005
	price := Black76(F, F, T, sigma, true)
	got := ImpliedVol(price, F, F, T, true)
	if got != 0 && math.Abs(got-sigma)/sigma > 0.01 {
		t.Errorf("ImpliedVol(Black76(sigma=%v)) = %v, want %v or 0", sigma, got, sigma)
	}
}
