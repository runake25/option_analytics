package metrics

import (
	"sync/atomic"
	"time"
)

// WorkerPoolMetrics tracks worker pool performance
type WorkerPoolMetrics struct {
	TotalWorkers      int     `json:"total_workers"`       // Total worker goroutines
	ActiveWorkers     int32   `json:"active_workers"`      // Currently processing
	PeakActiveWorkers int32   `json:"peak_active_workers"` // Peak concurrent workers
	QueueDepth        int     `json:"queue_depth"`         // Messages waiting
	QueueCapacity     int     `json:"queue_capacity"`      // Max queue size
	AvgProcessingTime float64 `json:"avg_processing_us"`   // Average processing time (μs)
	TotalProcessed    uint64  `json:"total_processed"`     // Total messages processed
	QueueUtilization  float64 `json:"queue_utilization"`   // Queue depth / capacity * 100
}

// WorkerPoolMonitor tracks worker pool metrics
type WorkerPoolMonitor struct {
	totalWorkers      int
	activeWorkers     int32 // atomic
	peakActiveWorkers int32 // atomic - tracks peak concurrent workers
	queueCapacity     int
	totalProcessed    uint64     // atomic
	totalProcessingNs uint64     // atomic (for average calculation)
	getQueueDepth     func() int // Function to get current queue depth
}

// NewWorkerPoolMonitor creates a new worker pool monitor
func NewWorkerPoolMonitor(totalWorkers, queueCapacity int, getQueueDepth func() int) *WorkerPoolMonitor {
	return &WorkerPoolMonitor{
		totalWorkers:  totalWorkers,
		queueCapacity: queueCapacity,
		getQueueDepth: getQueueDepth,
	}
}

// WorkerStart increments active worker count and tracks peak
func (m *WorkerPoolMonitor) WorkerStart() {
	newActive := atomic.AddInt32(&m.activeWorkers, 1)

	// Update peak if necessary (lock-free compare-and-swap)
	for {
		currentPeak := atomic.LoadInt32(&m.peakActiveWorkers)
		if newActive <= currentPeak {
			break
		}
		if atomic.CompareAndSwapInt32(&m.peakActiveWorkers, currentPeak, newActive) {
			break
		}
	}
}

// WorkerDone decrements active worker count and records processing time
func (m *WorkerPoolMonitor) WorkerDone(processingTime time.Duration) {
	atomic.AddInt32(&m.activeWorkers, -1)
	atomic.AddUint64(&m.totalProcessed, 1)
	atomic.AddUint64(&m.totalProcessingNs, uint64(processingTime.Nanoseconds()))
}

// GetMetrics returns current worker pool metrics
func (m *WorkerPoolMonitor) GetMetrics() WorkerPoolMetrics {
	totalProcessed := atomic.LoadUint64(&m.totalProcessed)
	totalProcessingNs := atomic.LoadUint64(&m.totalProcessingNs)
	activeWorkers := atomic.LoadInt32(&m.activeWorkers)
	peakActiveWorkers := atomic.LoadInt32(&m.peakActiveWorkers)

	// Calculate average processing time
	avgProcessingUs := 0.0
	if totalProcessed > 0 {
		avgNs := float64(totalProcessingNs) / float64(totalProcessed)
		avgProcessingUs = avgNs / 1000.0 // Convert to microseconds
	}

	// Get current queue depth
	queueDepth := 0
	if m.getQueueDepth != nil {
		queueDepth = m.getQueueDepth()
	}

	// Calculate queue utilization
	queueUtilization := 0.0
	if m.queueCapacity > 0 {
		queueUtilization = float64(queueDepth) / float64(m.queueCapacity) * 100.0
	}

	return WorkerPoolMetrics{
		TotalWorkers:      m.totalWorkers,
		ActiveWorkers:     activeWorkers,
		PeakActiveWorkers: peakActiveWorkers,
		QueueDepth:        queueDepth,
		QueueCapacity:     m.queueCapacity,
		AvgProcessingTime: avgProcessingUs,
		TotalProcessed:    totalProcessed,
		QueueUtilization:  queueUtilization,
	}
}

// ResetPeak resets the peak active workers counter (useful for monitoring windows)
func (m *WorkerPoolMonitor) ResetPeak() {
	atomic.StoreInt32(&m.peakActiveWorkers, 0)
}
