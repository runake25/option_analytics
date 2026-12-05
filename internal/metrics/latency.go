package metrics

import (
	"math"
	"sort"
	"sync"
	"time"
)

// ring keeps the most recent samples of a duration and reports percentiles over them.
type ring struct {
	mu      sync.Mutex
	samples []time.Duration
	next    int // next write position
	full    bool
	total   uint64
}

func newRing(n int) *ring { return &ring{samples: make([]time.Duration, n)} }

func (r *ring) add(d time.Duration) {
	r.mu.Lock()
	r.samples[r.next] = d
	if r.next = (r.next + 1) % len(r.samples); r.next == 0 {
		r.full = true
	}
	r.total++
	r.mu.Unlock()
}

// sorted returns a sorted copy of the held samples and their mean.
func (r *ring) sorted() ([]time.Duration, time.Duration) {
	r.mu.Lock()
	n := r.next
	if r.full {
		n = len(r.samples)
	}
	out := append([]time.Duration(nil), r.samples[:n]...)
	r.mu.Unlock()
	if n == 0 {
		return nil, 0
	}
	var sum time.Duration
	for _, d := range out {
		sum += d
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out, sum / time.Duration(n)
}

// percentile reads p (0..1) from sorted samples with linear interpolation.
func percentile(sorted []time.Duration, p float64) time.Duration {
	if len(sorted) == 0 {
		return 0
	}
	idx := float64(len(sorted)-1) * math.Min(math.Max(p, 0), 1)
	lo, hi := int(math.Floor(idx)), int(math.Ceil(idx))
	return sorted[lo] + time.Duration(float64(sorted[hi]-sorted[lo])*(idx-float64(lo)))
}

func us(d time.Duration) float64 { return float64(d.Microseconds()) }

// LatencyMetrics holds latency percentiles in microseconds.
type LatencyMetrics struct {
	P50              float64 `json:"p50_us"`
	P95              float64 `json:"p95_us"`
	P99              float64 `json:"p99_us"`
	P999             float64 `json:"p999_us"`
	Mean             float64 `json:"mean_us"`
	Min              float64 `json:"min_us"`
	Max              float64 `json:"max_us"`
	Count            int     `json:"count"`
	ThroughputPerSec float64 `json:"throughput_per_sec"` // samples recorded per second since start
}

// LatencyTracker tracks how long stream messages take to handle.
type LatencyTracker struct {
	*ring
	start time.Time
}

func NewLatencyTracker(maxSamples int) *LatencyTracker {
	return &LatencyTracker{ring: newRing(maxSamples), start: time.Now()}
}

func (t *LatencyTracker) Record(d time.Duration) { t.add(d) }

func (t *LatencyTracker) GetMetrics() LatencyMetrics {
	s, mean := t.sorted()
	if len(s) == 0 {
		return LatencyMetrics{}
	}
	t.mu.Lock()
	total := t.total
	t.mu.Unlock()
	return LatencyMetrics{
		P50: us(percentile(s, 0.50)), P95: us(percentile(s, 0.95)), P99: us(percentile(s, 0.99)), P999: us(percentile(s, 0.999)),
		Mean: us(mean), Min: us(s[0]), Max: us(s[len(s)-1]), Count: len(s),
		ThroughputPerSec: float64(total) / time.Since(t.start).Seconds(),
	}
}

// DataFreshnessMetrics holds exchange-to-store latency percentiles in microseconds.
type DataFreshnessMetrics struct {
	P50Us        float64 `json:"p50_us"`
	P95Us        float64 `json:"p95_us"`
	P99Us        float64 `json:"p99_us"`
	MeanUs       float64 `json:"mean_us"`
	Count        int     `json:"count"`
	LastUpdateMs int64   `json:"last_update_ms"` // when the last sample was recorded
}

// FreshnessTracker tracks the gap between Deribit's timestamp and our receipt.
type FreshnessTracker struct {
	*ring
	lastUpdate time.Time
}

func NewFreshnessTracker(maxSamples int) *FreshnessTracker {
	return &FreshnessTracker{ring: newRing(max(100, min(maxSamples, 10000)))}
}

// maxRecordedLatency caps one sample, so a bogus timestamp (0, or a unit
// mix-up) cannot dominate the mean.
const maxRecordedLatency = time.Hour

// Record takes Deribit's millisecond timestamp. A timestamp ahead of our clock
// is skew and is skipped. A feed that is far behind is exactly what this gauge
// must show, so late samples are kept (capped).
func (t *FreshnessTracker) Record(exchangeMs int64) {
	now := time.Now()
	d := now.Sub(time.UnixMilli(exchangeMs))
	if d < 0 {
		return
	}
	d = min(d, maxRecordedLatency)
	t.mu.Lock()
	t.lastUpdate = now
	t.mu.Unlock()
	t.add(d)
}

func (t *FreshnessTracker) GetMetrics() DataFreshnessMetrics {
	s, mean := t.sorted()
	t.mu.Lock()
	var last int64 // stays 0 until a sample arrives, so an idle tracker does not look fresh
	if !t.lastUpdate.IsZero() {
		last = t.lastUpdate.UnixMilli()
	}
	t.mu.Unlock()
	if len(s) == 0 {
		return DataFreshnessMetrics{LastUpdateMs: last}
	}
	return DataFreshnessMetrics{P50Us: us(percentile(s, 0.50)), P95Us: us(percentile(s, 0.95)), P99Us: us(percentile(s, 0.99)), MeanUs: us(mean), Count: len(s), LastUpdateMs: last}
}
