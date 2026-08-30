package metrics

import (
	"math"
	"sort"
	"sync"
	"time"
)

// OPTIMIZATION: Pool for temporary slices (zero allocations in GetMetrics)
var latencySlicePool = sync.Pool{
	New: func() interface{} {
		s := make([]time.Duration, 10000) // Max reasonable size
		return &s
	},
}

// LatencyMetrics tracks application latency percentiles
type LatencyMetrics struct {
	P50              float64 `json:"p50_us"`             // 50th percentile in microseconds
	P95              float64 `json:"p95_us"`             // 95th percentile
	P99              float64 `json:"p99_us"`             // 99th percentile
	P999             float64 `json:"p999_us"`            // 99.9th percentile
	Mean             float64 `json:"mean_us"`            // Mean latency
	Min              float64 `json:"min_us"`             // Minimum latency
	Max              float64 `json:"max_us"`             // Maximum latency
	Count            int     `json:"count"`              // Total samples
	ThroughputPerSec float64 `json:"throughput_per_sec"` // Operations per second
}

// LatencyTracker tracks latency with a rolling window using ring buffer
type LatencyTracker struct {
	mu            sync.RWMutex
	samples       []time.Duration
	head          int // Next write position
	maxSamples    int
	filled        bool // Whether we've wrapped around
	totalCount    uint64
	lastResetTime time.Time
}

// NewLatencyTracker creates a new latency tracker
func NewLatencyTracker(maxSamples int) *LatencyTracker {
	// ✅ FIX: Validate maxSamples to prevent pool slice overflow
	if maxSamples > 10000 {
		panic("maxSamples must not exceed 10000 (pool size limit)")
	}
	if maxSamples <= 0 {
		panic("maxSamples must be positive")
	}

	return &LatencyTracker{
		samples:       make([]time.Duration, maxSamples), // Preallocate full size
		head:          0,
		maxSamples:    maxSamples,
		filled:        false,
		lastResetTime: time.Now(),
	}
}

// Record records a latency sample using ring buffer (zero allocations)
func (t *LatencyTracker) Record(duration time.Duration) {
	t.mu.Lock()
	defer t.mu.Unlock()

	// Write to ring buffer
	t.samples[t.head] = duration
	t.head = (t.head + 1) % t.maxSamples

	// Mark as filled when we wrap around
	if t.head == 0 {
		t.filled = true
	}

	t.totalCount++
}

// GetMetrics calculates and returns latency metrics
func (t *LatencyTracker) GetMetrics() LatencyMetrics {
	t.mu.RLock()
	defer t.mu.RUnlock()

	// Determine actual sample count
	sampleCount := t.head
	if t.filled {
		sampleCount = t.maxSamples
	}

	if sampleCount == 0 {
		return LatencyMetrics{}
	}

	// OPTIMIZATION: Get slice from pool (zero allocation)
	// ✅ FIX: Fallback to allocation if sampleCount exceeds pool size
	var sorted []time.Duration
	var sortedPtr *[]time.Duration
	if sampleCount <= 10000 {
		sortedPtr = latencySlicePool.Get().(*[]time.Duration)
		sorted = (*sortedPtr)[:sampleCount]
		defer latencySlicePool.Put(sortedPtr)
	} else {
		// Fallback for edge cases (shouldn't happen with validation)
		sorted = make([]time.Duration, sampleCount)
	}

	// OPTIMIZATION: Copy samples AND calculate sum in one pass
	var sum time.Duration
	for i := 0; i < sampleCount; i++ {
		sorted[i] = t.samples[i]
		sum += t.samples[i]
	}
	mean := sum / time.Duration(sampleCount)

	// Sort for percentile calculations
	sort.Slice(sorted, func(i, j int) bool {
		return sorted[i] < sorted[j]
	})

	// Calculate percentiles
	p50 := percentile(sorted, 0.50)
	p95 := percentile(sorted, 0.95)
	p99 := percentile(sorted, 0.99)
	p999 := percentile(sorted, 0.999)

	// Calculate throughput
	timeSinceReset := time.Since(t.lastResetTime).Seconds()
	throughput := 0.0
	if timeSinceReset > 0 {
		throughput = float64(t.totalCount) / timeSinceReset
	}

	return LatencyMetrics{
		P50:              float64(p50.Microseconds()),
		P95:              float64(p95.Microseconds()),
		P99:              float64(p99.Microseconds()),
		P999:             float64(p999.Microseconds()),
		Mean:             float64(mean.Microseconds()),
		Min:              float64(sorted[0].Microseconds()),
		Max:              float64(sorted[len(sorted)-1].Microseconds()),
		Count:            len(sorted),
		ThroughputPerSec: throughput,
	}
}

// Reset clears all samples and resets counters
func (t *LatencyTracker) Reset() {
	t.mu.Lock()
	defer t.mu.Unlock()

	t.head = 0
	t.filled = false
	t.totalCount = 0
	t.lastResetTime = time.Now()
}

// percentile calculates the percentile value from sorted samples using linear interpolation
func percentile(sorted []time.Duration, p float64) time.Duration {
	if len(sorted) == 0 {
		return 0
	}

	// Clamp p to [0, 1]
	if p < 0 {
		p = 0
	}
	if p > 1 {
		p = 1
	}

	// Calculate float index: for n elements, indices are 0 to n-1
	floatIndex := float64(len(sorted)-1) * p

	// Get low and high indices
	low := int(math.Floor(floatIndex))
	high := int(math.Ceil(floatIndex))

	// If low == high, return that element
	if low == high {
		return sorted[low]
	}

	// Linear interpolation between sorted[low] and sorted[high]
	fraction := floatIndex - float64(low)
	lowVal := float64(sorted[low])
	highVal := float64(sorted[high])
	interpolated := lowVal + fraction*(highVal-lowVal)

	return time.Duration(interpolated)
}
