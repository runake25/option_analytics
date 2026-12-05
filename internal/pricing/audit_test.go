package pricing

import (
	"math"
	"testing"
)

// Audit tests for the pricing seam. Each test is named after its finding in
// .audit/findings-pricing.md and asserts the correct behaviour, so it fails
// today and passes once the finding is fixed.

// pricing-01: Params.Validate accepts these parameters and NewSlice returns a
// slice for them, yet Price returns values outside the model-free
// no-arbitrage bounds max(F-K,0) <= C <= F and max(K-F,0) <= P <= K (negative
// prices, prices above the forward). The truncation range from the cumulants
// is so wide that exp(b) swamps the cosine series. Either NewSlice must refuse
// such a (params, tau, config) triple or Price must stay inside the bounds.
func TestAuditPricing01PriceWithinArbitrageBounds(t *testing.T) {
	cases := []struct {
		name string
		p    Params
		tau  float64
		cfg  Config
	}{
		{"high-vol-of-vol with large jumps, 1y", Params{V0: 0.404, Kappa: 1.40, Theta: 0.116, Sigma: 1.97, Rho: 0.197, Lambda: 1.84, MuJ: 0.475, SigmaJ: 0.739}, 1, DefaultConfig()},
		{"model calibrator config N=128, 3m", Params{V0: 0.5, Kappa: 1, Theta: 0.5, Sigma: 2, Rho: -0.9, Lambda: 5, MuJ: -0.5, SigmaJ: 0.5}, 0.25, Config{N: 128, L: 10}},
	}
	const F = 60000.0
	for _, c := range cases {
		s, err := NewSlice(c.p, c.tau, c.cfg)
		if err != nil {
			continue // refusing the triple is an acceptable fix
		}
		var worst float64
		var worstK float64
		var worstIsCall bool
		for m := 0.3; m <= 3; m += 0.05 {
			K := F * m
			for _, isCall := range []bool{true, false} {
				v := s.Price(F, K, isCall)
				lo, hi := math.Max(F-K, 0), F
				if !isCall {
					lo, hi = math.Max(K-F, 0), K
				}
				excess := math.Max(lo-v, v-hi)
				if math.IsNaN(v) || math.IsInf(v, 0) {
					excess = math.Inf(1)
				}
				if excess > worst {
					worst, worstK, worstIsCall = excess, K, isCall
				}
			}
		}
		if worst > 1e-4*F {
			t.Errorf("%s: price leaves [intrinsic, bound] by %.4g USD (K=%.0f call=%v)", c.name, worst, worstK, worstIsCall)
		}
	}
}

// pricing-02: a NaN forward or strike gives NaN for a call but 0 for a put
// (the COS leg's comparisons are all false and the put is the direct leg), so
// invalid input is silently priced as a worthless put.
func TestAuditPricing02PriceNaNInputs(t *testing.T) {
	p := Params{V0: 0.36, Kappa: 2, Theta: 0.4, Sigma: 0.8, Rho: -0.3, Lambda: 1, MuJ: -0.05, SigmaJ: 0.15}
	s, err := NewSlice(p, 0.1, DefaultConfig())
	if err != nil {
		t.Fatal(err)
	}
	for _, isCall := range []bool{true, false} {
		if v := s.Price(math.NaN(), 60000, isCall); !math.IsNaN(v) {
			t.Errorf("Price(F=NaN, call=%v) = %v, want NaN", isCall, v)
		}
		if v := s.Price(60000, math.NaN(), isCall); !math.IsNaN(v) {
			t.Errorf("Price(K=NaN, call=%v) = %v, want NaN", isCall, v)
		}
	}
}
