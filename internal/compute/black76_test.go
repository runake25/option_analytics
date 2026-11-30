package compute

import (
	"math"
	"testing"
)

// Live Deribit ticker for ETH-20NOV26-1750-C captured 2026-11-17T04:46:09Z.
const (
	fixF     = 1831.35
	fixK     = 1750.0
	fixDays  = 3.134612731481482
	fixIV    = 0.6722
	fixMark  = 0.0527 // in ETH
	fixDelta = 0.77653
	fixGamma = 0.00262
	fixVega  = 0.50703
	fixTheta = -5.4364
	fixRho   = 0.11385
)

func relErr(got, want float64) float64 { return math.Abs(got-want) / math.Abs(want) }

func TestBlack76GreeksMatchDeribit(t *testing.T) {
	T := fixDays / 365
	g := Black76Greeks(fixF, fixK, T, fixIV, true)
	cases := []struct {
		name      string
		got, want float64
		tol       float64
	}{
		{"delta", g.Delta, fixDelta, 0.001},
		{"gamma", g.Gamma, fixGamma, 0.005}, // Deribit rounds gamma to 5 dp
		{"vega", g.Vega, fixVega, 0.001},
		{"theta", g.Theta, fixTheta, 0.001},
		{"rho", g.Rho, fixRho, 0.005},
	}
	for _, c := range cases {
		if e := relErr(c.got, c.want); e > c.tol {
			t.Errorf("%s = %.6f, Deribit %.6f (rel err %.4f%%)", c.name, c.got, c.want, e*100)
		}
	}

	price := Black76(fixF, fixK, T, fixIV, true) / fixF
	if e := relErr(price, fixMark); e > 0.005 {
		t.Errorf("mark = %.5f ETH, Deribit %.5f (rel err %.3f%%)", price, fixMark, e*100)
	}
}

func TestImpliedVolRoundTrip(t *testing.T) {
	for _, isCall := range []bool{true, false} {
		for _, K := range []float64{1200, 1600, 1830, 2100, 2800} {
			for _, vol := range []float64{0.3, 0.65, 1.5} {
				T := 30.0 / 365
				p := Black76(fixF, K, T, vol, isCall)
				if p-intrinsic(fixF, K, isCall) < 1e-6 {
					continue // no time value left to invert
				}
				if got := ImpliedVol(p, fixF, K, T, isCall); math.Abs(got-vol) > 1e-4 {
					t.Errorf("call=%v K=%v vol=%v: implied %v", isCall, K, vol, got)
				}
			}
		}
	}
}

func TestImpliedVolDegenerate(t *testing.T) {
	T := 10.0 / 365
	if v := ImpliedVol(0, fixF, fixK, T, true); v != 0 {
		t.Errorf("zero price: %v", v)
	}
	if v := ImpliedVol(10, fixF, fixK, T, true); v != 0 { // below intrinsic of 81.35
		t.Errorf("below intrinsic: %v", v)
	}
	if v := ImpliedVol(fixF+1, fixF, fixK, T, true); v != 0 {
		t.Errorf("above bound: %v", v)
	}
}
