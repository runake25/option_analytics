package model

import (
	"context"
	"fmt"
	"math"
	"testing"
	"time"

	"crypto-options-analytics/internal/compute"
	"crypto-options-analytics/internal/pricing"
	"crypto-options-analytics/internal/types"
)

type fakeSource struct{ opts []*types.OptionState }

func (f fakeSource) GetOptions(_ context.Context, _, _ string) ([]*types.OptionState, error) {
	return f.opts, nil
}

var truth = pricing.Params{V0: 0.36, Kappa: 2.0, Theta: 0.40, Sigma: 0.8, Rho: -0.3, Lambda: 1.0, MuJ: -0.05, SigmaJ: 0.15}

func syntheticChain(t *testing.T, p pricing.Params) []*types.OptionState {
	t.Helper()
	spot := 60000.0
	var out []*types.OptionState
	for i, days := range []float64{3, 7, 14, 30, 60, 90, 180} {
		tau := days / 365
		F := spot * (1 + 0.0004*days)
		s, err := pricing.NewSlice(p, tau, pricing.Config{N: 512, L: 12})
		if err != nil {
			t.Fatal(err)
		}
		exp := fmt.Sprintf("EXP%d", i)
		for _, m := range []float64{0.6, 0.7, 0.8, 0.9, 0.95, 1, 1.05, 1.1, 1.2, 1.35, 1.5} {
			K := math.Round(F*m/500) * 500
			for _, typ := range []string{"call", "put"} {
				isCall := typ == "call"
				price := s.Price(F, K, isCall)
				iv := compute.ImpliedVol(price, F, K, tau, isCall)
				if iv <= 0 {
					continue
				}
				coin := price / F
				out = append(out, &types.OptionState{
					InstrumentName: fmt.Sprintf("BTC-%s-%.0f-%s", exp, K, typ[:1]),
					Underlying:     "BTC", Expiration: exp, OptionType: typ, Strike: K,
					UnderlyingPrice: F, DaysToExpiry: days, MarkPrice: coin, MarkIV: iv * 100,
					BidPrice: coin * 0.98, AskPrice: coin * 1.02, BidIV: iv * 100 * 0.98, AskIV: iv * 100 * 1.02,
					OpenInterest: 100,
				})
			}
		}
	}
	return out
}

func TestCalibrateRecoversSyntheticSurface(t *testing.T) {
	opts := syntheticChain(t, truth)
	c := NewCalibrator(fakeSource{opts}, []string{"BTC"}, time.Minute)

	if c.Latest("BTC") != nil {
		t.Fatal("expected no result before first fit")
	}
	res, err := c.Calibrate(context.Background(), "BTC")
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("cold fit: wall=%dms rmse=%.4f vol pts n=%d params=%+v", res.DurationMS, res.RMSEVolPts, res.N, res.Params)
	if res.RMSEVolPts > 0.5 {
		t.Errorf("RMSE %.3f vol pts exceeds 0.5", res.RMSEVolPts)
	}
	if c.Latest("BTC") != res {
		t.Error("result not published")
	}

	// Scored against marks over every instrument, not just the calibration set.
	var sq float64
	for _, o := range opts {
		f, ok := res.Instruments[o.InstrumentName]
		if !ok {
			t.Fatalf("no model output for %s", o.InstrumentName)
		}
		sq += f.IVResidual * f.IVResidual
		if f.ModelDelta == 0 {
			t.Errorf("%s: zero model delta", o.InstrumentName)
		}
		if f.OutsideQuotes && math.Abs(f.IVResidual) < 0.5 {
			t.Errorf("%s flagged outside quotes with residual %.3f", o.InstrumentName, f.IVResidual)
		}
	}
	if rm := math.Sqrt(sq / float64(len(opts))); rm > 0.5 {
		t.Errorf("all-instrument residual RMSE %.3f", rm)
	}

	// Warm start from the previous fit should be far cheaper.
	res2, err := c.Calibrate(context.Background(), "BTC")
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("warm fit: wall=%dms rmse=%.4f", res2.DurationMS, res2.RMSEVolPts)
	if res2.RMSEVolPts > 0.5 {
		t.Errorf("warm RMSE %.3f", res2.RMSEVolPts)
	}
}

func TestOutsideQuotesAndFilters(t *testing.T) {
	opts := syntheticChain(t, truth)
	c := NewCalibrator(fakeSource{opts}, []string{"BTC"}, time.Minute)

	// Too few usable quotes must not publish anything.
	few := fakeSource{opts[:4]}
	c.src = few
	if _, err := c.Calibrate(context.Background(), "BTC"); err == nil {
		t.Error("expected error with 4 options")
	}
	if c.Latest("BTC") != nil {
		t.Error("nothing should be published on failure")
	}

	// Options without quotes, OI, or enough time are excluded from the fit.
	bad := *opts[0]
	bad.OpenInterest = 0
	short := *opts[1]
	short.DaysToExpiry = 1
	noq := *opts[2]
	noq.BidIV = 0
	_, pts := c.buildSet([]*types.OptionState{&bad, &short, &noq})
	if len(pts) != 0 {
		t.Errorf("expected 0 points, got %d", len(pts))
	}
	// Only the OTM side is used.
	_, pts = c.buildSet(opts)
	for _, p := range pts {
		if p.isCall != (p.K >= p.F) {
			t.Fatalf("ITM point selected: %+v", p)
		}
	}
}

func TestSolveIVMatchesCompute(t *testing.T) {
	for _, call := range []bool{true, false} {
		for _, K := range []float64{50, 90, 100, 130, 200} {
			price := compute.Black76(100, K, 0.3, 0.7, call)
			got := solveIV(price, 100, K, 0.3, call, 0.5)
			ref := compute.ImpliedVol(price, 100, K, 0.3, call)
			if math.Abs(got-ref) > 1e-5 {
				t.Errorf("K=%v call=%v: %v vs %v", K, call, got, ref)
			}
		}
	}
}

func TestInRangeAndMinDays(t *testing.T) {
	opts := syntheticChain(t, truth)
	c := NewCalibrator(fakeSource{opts}, []string{"BTC"}, time.Minute)
	c.minDays = 7
	res, err := c.Calibrate(context.Background(), "BTC")
	if err != nil {
		t.Fatal(err)
	}
	if res.MinDays != 7 {
		t.Errorf("MinDays = %v", res.MinDays)
	}
	var in, out int
	for _, o := range opts {
		f := res.Instruments[o.InstrumentName]
		if f.ModelIV <= 0 {
			t.Fatalf("%s: model_iv must be kept for every instrument", o.InstrumentName)
		}
		if o.DaysToExpiry < 7 && f.InRange {
			t.Errorf("%s in range at %v days", o.InstrumentName, o.DaysToExpiry)
		}
		if !f.InRange && f.OutsideQuotes {
			t.Errorf("%s outside_quotes set while out of range", o.InstrumentName)
		}
		if f.InRange {
			in++
		} else {
			out++
		}
	}
	if in == 0 || out == 0 {
		t.Errorf("expected both in-range and out-of-range instruments, got %d/%d", in, out)
	}
	_, pts := c.buildSet(opts)
	for _, p := range pts {
		if p.tau*365 < 7-1e-9 {
			t.Fatalf("point with %v days in fit", p.tau*365)
		}
	}
}
