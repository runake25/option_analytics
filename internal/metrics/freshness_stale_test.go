package metrics

import (
	"testing"
	"time"
)

// Record discards every sample older than 10 s, so a feed that is 30 s behind the
// exchange reports Count 0 and p50/p95/p99/mean of 0 us, the same as "no data yet" and the best
// possible freshness. The tracker is the data-freshness gauge; it cannot report the case it exists for.
func TestFreshnessReportsAFeedThatIsFarBehind(t *testing.T) {
	tr := NewFreshnessTracker(100)
	for i := 0; i < 50; i++ {
		tr.Record(time.Now().Add(-30 * time.Second).UnixMilli())
	}
	m := tr.GetMetrics()
	if m.Count == 0 || m.P50Us < 29*1e6 {
		t.Fatalf("30 s stale feed reported as count=%d p50=%.0f us; want count=50 and p50 about 30,000,000 us", m.Count, m.P50Us)
	}
}

func TestFreshnessIdleTrackerDoesNotReportAnUpdate(t *testing.T) {
	if m := NewFreshnessTracker(100).GetMetrics(); m.LastUpdateMs != 0 || m.Count != 0 {
		t.Fatalf("idle tracker = %+v, want no samples and last_update_ms 0", m)
	}
}
