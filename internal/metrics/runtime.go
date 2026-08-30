package metrics

import (
	"runtime"
	"sync"
	"time"
)

// GoRuntimeMetrics tracks Go runtime performance metrics
type GoRuntimeMetrics struct {
	// Goroutines
	NumGoroutine int `json:"num_goroutine"` // Total goroutines (track growth over time for leak detection)

	// GC Metrics
	GCPauseNs     uint64  `json:"gc_pause_ns"`     // Last GC pause in nanoseconds
	GCPauseMs     float64 `json:"gc_pause_ms"`     // Last GC pause in milliseconds
	NumGC         uint32  `json:"num_gc"`          // Total GC runs
	GCCPUFraction float64 `json:"gc_cpu_fraction"` // GC CPU usage (0-1)
	GCFrequency   float64 `json:"gc_frequency"`    // GC runs per minute

	// Memory Metrics
	HeapAlloc    uint64  `json:"heap_alloc"`        // Bytes allocated and in use
	HeapInuse    uint64  `json:"heap_inuse"`        // Bytes in in-use spans
	HeapIdle     uint64  `json:"heap_idle"`         // Bytes in idle spans
	HeapReleased uint64  `json:"heap_released"`     // Bytes released to OS
	StackInuse   uint64  `json:"stack_inuse"`       // Bytes in stack spans
	AllocRate    float64 `json:"alloc_rate_mb_sec"` // MB/sec allocation rate

	// Calculated Metrics
	HeapUsagePercent float64   `json:"heap_usage_percent"` // (Inuse / (Inuse + Idle)) * 100
	LastUpdated      time.Time `json:"last_updated"`
}

// RuntimeMonitor tracks Go runtime metrics over time
type RuntimeMonitor struct {
	mu             sync.RWMutex
	lastMemStats   runtime.MemStats
	lastNumGC      uint32
	lastGCTime     time.Time
	lastTotalAlloc uint64
	lastSampleTime time.Time
}

// NewRuntimeMonitor creates a new runtime monitor
func NewRuntimeMonitor() *RuntimeMonitor {
	monitor := &RuntimeMonitor{
		lastSampleTime: time.Now(),
		lastGCTime:     time.Now(),
	}

	// Initialize with first sample
	var memStats runtime.MemStats
	runtime.ReadMemStats(&memStats)
	monitor.lastMemStats = memStats
	monitor.lastNumGC = memStats.NumGC
	monitor.lastTotalAlloc = memStats.TotalAlloc

	return monitor
}

// GetMetrics returns current Go runtime metrics
func (m *RuntimeMonitor) GetMetrics() GoRuntimeMetrics {
	m.mu.Lock()
	defer m.mu.Unlock()

	var memStats runtime.MemStats
	runtime.ReadMemStats(&memStats)

	now := time.Now()
	timeSinceLastSample := now.Sub(m.lastSampleTime).Seconds()

	// Calculate allocation rate (MB/sec)
	allocRate := 0.0
	if timeSinceLastSample > 0 {
		bytesAllocated := memStats.TotalAlloc - m.lastTotalAlloc
		allocRate = float64(bytesAllocated) / (1024 * 1024) / timeSinceLastSample
	}

	// Calculate GC frequency (runs per minute)
	gcFrequency := 0.0
	if timeSinceLastSample > 0 {
		gcRuns := memStats.NumGC - m.lastNumGC
		gcFrequency = float64(gcRuns) / timeSinceLastSample * 60.0
	}

	// Get last GC pause time
	gcPauseNs := uint64(0)
	if memStats.NumGC > 0 {
		gcPauseNs = memStats.PauseNs[(memStats.NumGC+255)%256]
	}

	// Calculate heap usage percentage
	heapTotal := memStats.HeapInuse + memStats.HeapIdle
	heapUsagePercent := 0.0
	if heapTotal > 0 {
		heapUsagePercent = float64(memStats.HeapInuse) / float64(heapTotal) * 100.0
	}

	// Update last values
	m.lastMemStats = memStats
	m.lastNumGC = memStats.NumGC
	m.lastTotalAlloc = memStats.TotalAlloc
	m.lastSampleTime = now

	return GoRuntimeMetrics{
		NumGoroutine:     runtime.NumGoroutine(),
		GCPauseNs:        gcPauseNs,
		GCPauseMs:        float64(gcPauseNs) / 1e6,
		NumGC:            memStats.NumGC,
		GCCPUFraction:    memStats.GCCPUFraction,
		GCFrequency:      gcFrequency,
		HeapAlloc:        memStats.HeapAlloc,
		HeapInuse:        memStats.HeapInuse,
		HeapIdle:         memStats.HeapIdle,
		HeapReleased:     memStats.HeapReleased,
		StackInuse:       memStats.StackInuse,
		AllocRate:        allocRate,
		HeapUsagePercent: heapUsagePercent,
		LastUpdated:      now,
	}
}

// Note: Blocked goroutine tracking removed
// Reason: Heuristic was unreliable. Better to track total goroutine count
// and alert if it grows unbounded (indicates goroutine leak)
