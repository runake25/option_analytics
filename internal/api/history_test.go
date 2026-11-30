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

func TestHistoryCacheTTL(t *testing.T) {
	tests := []struct {
		name string
		step time.Duration
		want time.Duration
	}{
		{"below floor", time.Second, 10 * time.Second},
		{"30s bucket", 30 * time.Second, 30 * time.Second},
		{"1m bucket", time.Minute, time.Minute},
		{"exactly cap", 5 * time.Minute, 5 * time.Minute},
		{"15m bucket clamped", 15 * time.Minute, 5 * time.Minute},
		{"1h bucket clamped", time.Hour, 5 * time.Minute},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := historyCacheTTL(tt.step); got != tt.want {
				t.Fatalf("historyCacheTTL(%v) = %v, want %v", tt.step, got, tt.want)
			}
		})
	}
}

func TestHistoryCacheKey(t *testing.T) {
	const inst = "BTC-27DEC26-100000-C"
	at := func(h, m, s int) time.Time { return time.Date(2026, 11, 18, h, m, s, 0, time.UTC) }
	key := func(tf string, start, end time.Time) string {
		src := historySources[tf]
		as, ae := alignHistoryWindow(src.step, start, end)
		return historyCacheKey(inst, tf, as, ae)
	}

	t.Run("same bucket shares a key", func(t *testing.T) {
		a := key("1h", at(16, 0, 5), at(17, 0, 5))
		b := key("1h", at(16, 0, 40), at(17, 0, 55))
		if a != b {
			t.Fatalf("keys differ within one bucket: %s vs %s", a, b)
		}
	})

	tests := []struct {
		name       string
		tf         string
		s1, e1     time.Time
		s2, e2     time.Time
		wantSameAs bool
	}{
		{"1h: next minute is a new key", "1h", at(16, 0, 0), at(17, 0, 0), at(16, 1, 0), at(17, 1, 0), false},
		{"15m: 30s bucket rolls over", "15m", at(16, 45, 10), at(17, 0, 10), at(16, 45, 40), at(17, 0, 40), false},
		{"15m: same 30s bucket", "15m", at(16, 45, 1), at(17, 0, 1), at(16, 45, 29), at(17, 0, 29), true},
		{"4h: same 5m bucket", "4h", at(12, 31, 0), at(16, 31, 0), at(12, 34, 59), at(16, 34, 59), true},
		{"24h: next 15m bucket", "24h", at(16, 0, 0), at(16, 0, 0).Add(24 * time.Hour), at(16, 15, 0), at(16, 15, 0).Add(24 * time.Hour), false},
		{"7d: same hour", "7d", at(1, 10, 0), at(1, 10, 0).Add(7 * 24 * time.Hour), at(1, 50, 0), at(1, 50, 0).Add(7 * 24 * time.Hour), true},
		{"same day, different window (the original bug)", "1h", at(16, 0, 0), at(20, 0, 0), at(19, 37, 0), at(20, 37, 0), false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			k1, k2 := key(tt.tf, tt.s1, tt.e1), key(tt.tf, tt.s2, tt.e2)
			if (k1 == k2) != tt.wantSameAs {
				t.Fatalf("same=%v, want %v (%s vs %s)", k1 == k2, tt.wantSameAs, k1, k2)
			}
		})
	}

	t.Run("timeframe and instrument are part of the key", func(t *testing.T) {
		s, e := at(16, 0, 0), at(17, 0, 0)
		as, ae := alignHistoryWindow(time.Minute, s, e)
		if historyCacheKey(inst, "1h", as, ae) == historyCacheKey(inst, "4h", as, ae) {
			t.Fatal("timeframe missing from key")
		}
		if historyCacheKey(inst, "1h", as, ae) == historyCacheKey("ETH-27DEC26-4000-C", "1h", as, ae) {
			t.Fatal("instrument missing from key")
		}
	})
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
