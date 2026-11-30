package model

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"math"
	"os"
	"sort"
	"testing"
	"time"

	"crypto-options-analytics/internal/types"
)

func loadSnapshot(t *testing.T) []*types.OptionState {
	t.Helper()
	f, err := os.Open("testdata/live_snapshot.json.gz")
	if err != nil {
		t.Skip("no snapshot: ", err)
	}
	defer f.Close()
	zr, err := gzip.NewReader(f)
	if err != nil {
		t.Fatal(err)
	}
	var all []*types.OptionState
	if err := json.NewDecoder(zr).Decode(&all); err != nil {
		t.Fatal(err)
	}
	return all
}

// TestCalibrationHardCap checks that a cold fit honours its wall-time budget
// even when a Nelder-Mead restart is mid-flight.
func TestCalibrationHardCap(t *testing.T) {
	all := loadSnapshot(t)
	for _, u := range []string{"BTC", "ETH"} {
		var opts []*types.OptionState
		for _, o := range all {
			if o.Underlying == u {
				opts = append(opts, o)
			}
		}
		c := NewCalibrator(fakeSource{opts}, []string{u}, time.Minute)
		c.budget = 500 * time.Millisecond
		start := time.Now()
		res, err := c.Calibrate(context.Background(), u)
		el := time.Since(start)
		if err != nil {
			t.Fatal(err)
		}
		t.Logf("%s cold with 500ms budget: %v rmse=%.3f", u, el, res.RMSEVolPts)
		if el > 600*time.Millisecond {
			t.Errorf("%s took %v, want <= 600ms", u, el)
		}
		if math.IsNaN(res.RMSEVolPts) || math.IsInf(res.RMSEVolPts, 0) {
			t.Errorf("%s rmse not finite", u)
		}
	}
}

// TestLiveSnapshotCalibration calibrates against a recorded live chain
// (testdata/live_snapshot.json.gz, from GET /api/options) and logs fit quality and
// residual buckets. It asserts only loose sanity so it stays stable as the
// market moves; run with -v to read the numbers.
func TestLiveSnapshotCalibration(t *testing.T) {
	all := loadSnapshot(t)
	for _, u := range []string{"BTC", "ETH"} {
		var opts []*types.OptionState
		for _, o := range all {
			if o.Underlying == u {
				opts = append(opts, o)
			}
		}
		c := NewCalibrator(fakeSource{opts}, []string{u}, time.Minute)
		c.budget = 10 * time.Second
		cold, err := c.Calibrate(context.Background(), u)
		if err != nil {
			t.Fatalf("%s: %v", u, err)
		}
		t.Logf("%s cold: %dms rmse=%.3f n=%d params=%+v", u, cold.DurationMS, cold.RMSEVolPts, cold.N, cold.Params)
		res, err := c.Calibrate(context.Background(), u)
		if err != nil {
			t.Fatal(err)
		}
		flagged, inRange := 0, 0
		for _, f := range res.Instruments {
			if f.OutsideQuotes {
				flagged++
			}
			if f.InRange {
				inRange++
			}
		}
		t.Logf("%s warm: %dms rmse=%.3f n=%d min_days=%.1f instruments=%d in_range=%d outside_quotes=%d",
			u, res.DurationMS, res.RMSEVolPts, res.N, res.MinDays, len(res.Instruments), inRange, flagged)

		type bucket struct {
			name string
			f    func(days, ad float64) bool
			r    []float64
		}
		bs := []*bucket{
			{name: ">30d", f: func(d, a float64) bool { return d > 30 }},
			{name: "7-30d body", f: func(d, a float64) bool { return d >= 7 && d <= 30 && a >= 0.1 }},
			{name: "7-30d wings", f: func(d, a float64) bool { return d >= 7 && d <= 30 && a < 0.1 }},
			{name: "2-7d body", f: func(d, a float64) bool { return d >= 2 && d < 7 && a >= 0.1 }},
			{name: "2-7d wings", f: func(d, a float64) bool { return d >= 2 && d < 7 && a < 0.1 }},
			{name: "<2d", f: func(d, a float64) bool { return d < 2 }},
		}
		for _, o := range opts {
			f, ok := res.Instruments[o.InstrumentName]
			if !ok {
				continue
			}
			ad := math.Abs(o.Delta)
			if ad > 0.5 {
				ad = 1 - ad // OTM-equivalent
			}
			for _, b := range bs {
				if b.f(o.DaysToExpiry, ad) {
					b.r = append(b.r, math.Abs(f.IVResidual))
				}
			}
		}
		for _, b := range bs {
			if len(b.r) == 0 {
				continue
			}
			sort.Float64s(b.r)
			t.Logf("%s %-12s n=%3d median=%.2f p90=%.2f", u, b.name, len(b.r), b.r[len(b.r)/2], b.r[len(b.r)*9/10])
		}
		if res.RMSEVolPts > 3 {
			t.Errorf("%s rmse %.2f too high", u, res.RMSEVolPts)
		}
	}
}
