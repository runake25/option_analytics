package api

import (
	"testing"
	"time"
)

func TestHistorySourcesCoverAllowedTimeframes(t *testing.T) {
	allowed := map[string]string{
		"option_ticks": "time",
		"option_1min":  "bucket",
		"option_15min": "bucket",
		"option_1hour": "bucket",
	}
	for tf := range AllowedBucketIntervals {
		src, ok := historySources[tf]
		if !ok {
			t.Fatalf("timeframe %s has no history source", tf)
		}
		col, ok := allowed[src.relation]
		if !ok || col != src.timeCol {
			t.Fatalf("timeframe %s maps to unexpected source %+v", tf, src)
		}
	}
	if len(historySources) != len(AllowedBucketIntervals) {
		t.Fatalf("historySources has %d entries, want %d", len(historySources), len(AllowedBucketIntervals))
	}
}

func TestHistorySourceStepMatchesSQLBucket(t *testing.T) {
	want := map[string]time.Duration{
		"30 seconds": 30 * time.Second,
		"1 minute":   time.Minute,
		"5 minutes":  5 * time.Minute,
		"15 minutes": 15 * time.Minute,
		"1 hour":     time.Hour,
	}
	for tf, src := range historySources {
		if d, ok := want[src.bucket]; !ok || d != src.step {
			t.Errorf("timeframe %s: bucket %q has step %v", tf, src.bucket, src.step)
		}
	}
}

func TestAlignHistoryWindow(t *testing.T) {
	start := time.Date(2026, 11, 18, 16, 3, 27, 0, time.UTC)
	end := time.Date(2026, 11, 18, 20, 7, 59, 0, time.UTC)
	tests := []struct {
		step               time.Duration
		wantStart, wantEnd time.Time
	}{
		{30 * time.Second, time.Date(2026, 11, 18, 16, 3, 0, 0, time.UTC), time.Date(2026, 11, 18, 20, 7, 30, 0, time.UTC)},
		{5 * time.Minute, time.Date(2026, 11, 18, 16, 0, 0, 0, time.UTC), time.Date(2026, 11, 18, 20, 5, 0, 0, time.UTC)},
		{time.Hour, time.Date(2026, 11, 18, 16, 0, 0, 0, time.UTC), time.Date(2026, 11, 18, 20, 0, 0, 0, time.UTC)},
	}
	for _, tt := range tests {
		// A non-UTC input must align identically.
		gs, ge := alignHistoryWindow(tt.step, start.In(time.FixedZone("x", 5*3600+1800)), end)
		if !gs.Equal(tt.wantStart) || !ge.Equal(tt.wantEnd) {
			t.Errorf("step %v: got %v..%v, want %v..%v", tt.step, gs, ge, tt.wantStart, tt.wantEnd)
		}
	}
}
