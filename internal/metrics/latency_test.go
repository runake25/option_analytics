package metrics

import (
	"testing"
	"time"
)

func TestLatencyPercentilesOverTheHeldWindow(t *testing.T) {
	tr := NewLatencyTracker(100)
	for i := 1; i <= 150; i++ { // wraps: only 51..150 remain
		tr.Record(time.Duration(i) * time.Microsecond)
	}
	m := tr.GetMetrics()
	if m.Count != 100 || m.Min != 51 || m.Max != 150 {
		t.Fatalf("window = count %d min %v max %v, want 100/51/150", m.Count, m.Min, m.Max)
	}
	if m.P50 < 100 || m.P50 > 101 || m.Mean != 100 {
		t.Fatalf("p50 %v mean %v, want ~100.5 and 100", m.P50, m.Mean)
	}
	if m.ThroughputPerSec <= 0 {
		t.Fatal("throughput should count every recorded sample")
	}
}

func TestFreshnessSkipsBadTimestamps(t *testing.T) {
	tr := NewFreshnessTracker(100)
	now := time.Now()
	tr.Record(now.Add(time.Minute).UnixMilli())  // future
	tr.Record(now.Add(-time.Minute).UnixMilli()) // over 10 s old
	if got := tr.GetMetrics().Count; got != 0 {
		t.Fatalf("bad timestamps were recorded: %d", got)
	}
	tr.Record(now.Add(-50 * time.Millisecond).UnixMilli())
	m := tr.GetMetrics()
	if m.Count != 1 || m.P50Us < 50_000 || m.P50Us > 500_000 {
		t.Fatalf("freshness = %+v, want one sample near 50 ms", m)
	}
}
