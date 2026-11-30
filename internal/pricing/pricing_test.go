package pricing

import (
	"math"
	"testing"

	"crypto-options-analytics/internal/compute"
)

func mustSlice(t *testing.T, p Params, tau float64, cfg Config) *Slice {
	t.Helper()
	s, err := NewSlice(p, tau, cfg)
	if err != nil {
		t.Fatalf("NewSlice: %v", err)
	}
	return s
}

// Fang & Oosterlee (2008), Heston test case, r = q = 0 so F = S0.
func TestHestonFangOosterleeReference(t *testing.T) {
	p := Params{V0: 0.0175, Kappa: 1.5768, Theta: 0.0398, Sigma: 0.5751, Rho: -0.5711}
	const want = 5.785155450
	// Convergence is exponential in N but the truncation range is wide
	// (L*sqrt(c2+sqrt(c4))), so N=160 sits at 2e-5 and N=256 is below 1e-7.
	for _, n := range []int{256, 384, 512} {
		for _, L := range []float64{10, 12} {
			s := mustSlice(t, p, 1, Config{N: n, L: L})
			got := s.Price(100, 100, true)
			if math.Abs(got-want) > 1e-5 {
				t.Errorf("N=%d L=%v: call=%.9f want %.9f (err %.2e)", n, L, got, want, got-want)
			}
		}
	}
}

func TestBlackScholesLimit(t *testing.T) {
	const sig = 0.6
	p := Params{V0: sig * sig, Kappa: 2, Theta: sig * sig, Sigma: 1e-4, Rho: 0}
	const tau = 0.5
	s := mustSlice(t, p, tau, DefaultConfig())
	for K := 70.0; K <= 130; K += 5 {
		for _, call := range []bool{true, false} {
			got := s.Price(100, K, call)
			want := compute.Black76(100, K, tau, sig, call)
			if math.Abs(got-want) > 1e-4*want {
				t.Errorf("K=%v call=%v: got %.8f want %.8f", K, call, got, want)
			}
		}
	}
}

// mertonPrice is the Merton (1976) series on the forward with the jump
// compensator folded into the forward measure.
func mertonPrice(F, K, tau, sig, lambda, muJ, sigJ float64, isCall bool) float64 {
	kk := math.Exp(muJ+0.5*sigJ*sigJ) - 1
	total, pn := 0.0, math.Exp(-lambda*tau)
	for n := 0; n < 80; n++ {
		if n > 0 {
			pn *= lambda * tau / float64(n)
		}
		v := sig*sig*tau + float64(n)*sigJ*sigJ
		mn := math.Exp(-lambda*kk*tau + float64(n)*(muJ+0.5*sigJ*sigJ))
		total += pn * compute.Black76(F*mn, K, tau, math.Sqrt(v/tau), isCall)
	}
	return total
}

func TestMertonLimit(t *testing.T) {
	const sig, tau = 0.4, 0.75
	p := Params{V0: sig * sig, Kappa: 2, Theta: sig * sig, Sigma: 1e-4, Rho: 0, Lambda: 1.2, MuJ: -0.1, SigmaJ: 0.25}
	s := mustSlice(t, p, tau, DefaultConfig())
	for K := 70.0; K <= 140; K += 10 {
		for _, call := range []bool{true, false} {
			got := s.Price(100, K, call)
			want := mertonPrice(100, K, tau, sig, p.Lambda, p.MuJ, p.SigmaJ, call)
			if math.Abs(got-want) > 1e-4*math.Max(want, 0.01) {
				t.Errorf("K=%v call=%v: got %.8f want %.8f", K, call, got, want)
			}
		}
	}
}

func TestParityMonotoneConvex(t *testing.T) {
	p := Params{V0: 0.5, Kappa: 1.2, Theta: 0.6, Sigma: 1.1, Rho: -0.3, Lambda: 3, MuJ: -0.08, SigmaJ: 0.15}
	for _, tau := range []float64{3.0 / 365, 0.1, 0.5, 1} {
		s := mustSlice(t, p, tau, DefaultConfig())
		F := 100.0
		prev, prev2 := math.NaN(), math.NaN()
		for K := 60.0; K <= 160; K += 5 {
			c, pu := s.Price(F, K, true), s.Price(F, K, false)
			if d := math.Abs(c - pu - (F - K)); d > 1e-8 {
				t.Errorf("tau=%v K=%v parity error %.2e", tau, K, d)
			}
			if !math.IsNaN(prev) && c > prev+1e-10 {
				t.Errorf("tau=%v K=%v call not decreasing: %v -> %v", tau, K, prev, c)
			}
			if !math.IsNaN(prev2) && c-2*prev+prev2 < -1e-8 {
				t.Errorf("tau=%v K=%v call not convex", tau, K)
			}
			prev2, prev = prev, c
		}
	}
}

func TestHestonN160Within1e4(t *testing.T) {
	p := Params{V0: 0.0175, Kappa: 1.5768, Theta: 0.0398, Sigma: 0.5751, Rho: -0.5711}
	got := mustSlice(t, p, 1, Config{N: 160, L: 10}).Price(100, 100, true)
	if math.Abs(got-5.785155450) > 1e-4 {
		t.Errorf("N=160 call=%.9f", got)
	}
}

// The calibrator runs at N=128; its implied vols must stay close to a
// converged reference even at the short end where jumps widen the range.
func TestCalibrationConfigAccuracy(t *testing.T) {
	p := Params{V0: 0.4, Kappa: 2, Theta: 0.45, Sigma: 1.2, Rho: -0.3, Lambda: 2, MuJ: -0.08, SigmaJ: 0.2}
	for _, days := range []float64{2, 7, 30, 180} {
		tau := days / 365
		fast := mustSlice(t, p, tau, Config{N: 128, L: 10})
		ref := mustSlice(t, p, tau, Config{N: 2048, L: 10})
		for _, m := range []float64{0.7, 0.85, 1, 1.15, 1.4} {
			K := 100 * m
			call := K >= 100
			a := compute.ImpliedVol(fast.Price(100, K, call), 100, K, tau, call)
			b := compute.ImpliedVol(ref.Price(100, K, call), 100, K, tau, call)
			if math.Abs(a-b)*100 > 0.05 {
				t.Errorf("days=%v K=%v: iv %.4f vs reference %.4f", days, K, a, b)
			}
		}
	}
}

func TestDeltaMatchesBlack(t *testing.T) {
	const sig, tau = 0.5, 0.25
	p := Params{V0: sig * sig, Kappa: 2, Theta: sig * sig, Sigma: 1e-4}
	s := mustSlice(t, p, tau, DefaultConfig())
	got := s.Delta(100, 110, true)
	want := compute.Black76Greeks(100, 110, tau, sig, true).Delta
	if math.Abs(got-want) > 1e-4 {
		t.Errorf("delta got %v want %v", got, want)
	}
}
