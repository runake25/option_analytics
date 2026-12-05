package api

import (
	"context"
	"net/http"
	"runtime"
	"time"

	"github.com/bytedance/sonic"

	"crypto-options-analytics/internal/metrics"
	"crypto-options-analytics/internal/types"
)

// IndexSource provides spot index prices keyed by currency.
type IndexSource interface {
	IndexPrices() map[string]float64
}

// GetIndexPricesHandler returns the live BTC and ETH spot index prices.
func GetIndexPricesHandler(src IndexSource) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if err := sonic.ConfigDefault.NewEncoder(w).Encode(src.IndexPrices()); err != nil {
			http.Error(w, `{"error":"Failed to encode response"}`, http.StatusInternalServerError)
		}
	}
}

// OptionCacheReader reads the live option chain
type OptionCacheReader interface {
	GetOptions(ctx context.Context, underlying string, optionType string) ([]*types.OptionState, error)
}

// GetOptionsHandler returns multiple options from Redis
// OPTIMIZATION #1: Removed dead fallback code (optStore parameter removed)
func GetOptionsHandler(optionCache OptionCacheReader) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()

		underlying := r.URL.Query().Get("underlying")
		optionType := r.URL.Query().Get("option_type")

		options, err := optionCache.GetOptions(ctx, underlying, optionType)
		if err != nil {
			http.Error(w, `{"error":"live data unavailable"}`, http.StatusServiceUnavailable)
			return
		}

		if len(options) == 0 {
			http.Error(w, `{"error":"No option data available"}`, http.StatusNotFound)
			return
		}

		w.Header().Set("X-Data-Source", "memory")
		w.Header().Set("Content-Type", "application/json")
		if err := sonic.ConfigDefault.NewEncoder(w).Encode(options); err != nil {
			http.Error(w, `{"error":"Failed to encode response"}`, http.StatusInternalServerError)
		}
	}
}

// CORSMiddleware adds CORS headers to allow frontend access
func CORSMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
		w.Header().Set("Access-Control-Expose-Headers", "Content-Length")

		if r.Method == "OPTIONS" {
			w.WriteHeader(http.StatusOK)
			return
		}

		next.ServeHTTP(w, r)
	})
}

// ComprehensiveMetricsResponse represents all performance metrics
type ComprehensiveMetricsResponse struct {
	GoRuntime         metrics.GoRuntimeMetrics     `json:"go_runtime"`
	Latency           metrics.LatencyMetrics       `json:"latency"`
	WorkerPool        metrics.WorkerPoolMetrics    `json:"worker_pool"`
	DataFreshness     metrics.DataFreshnessMetrics `json:"data_freshness"`
	Pipeline          map[string]any               `json:"pipeline,omitempty"` // feed, publisher, clients
	GoroutineCount    int                          `json:"goroutine_count"`
	PersistenceWorker map[string]uint64            `json:"persistence_worker,omitempty"`
	ServerStartTime   int64                        `json:"server_start_time"` // Unix timestamp in seconds
	UptimeSeconds     float64                      `json:"uptime_seconds"`
}

// PersistenceWorkerMetrics interface for getting persistence worker metrics
type PersistenceWorkerMetrics interface {
	GetMetrics() map[string]uint64
}

// WebSocketClient interface for getting WebSocket metrics
type WebSocketClient interface {
	GetWorkerPoolMonitor() *metrics.WorkerPoolMonitor
	GetFreshnessTracker() *metrics.FreshnessTracker
}

// GetMetricsHandler returns comprehensive performance metrics
// OPTIMIZATION #8: Removed unused optStore parameter (dead code)
func GetMetricsHandler(runtimeMonitor *metrics.RuntimeMonitor, latencyTracker *metrics.LatencyTracker, pipeline func() map[string]any, persistenceWorker PersistenceWorkerMetrics, wsClient WebSocketClient, serverStartTime time.Time) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		// Get Go runtime metrics
		runtimeMetrics := runtimeMonitor.GetMetrics()

		// Get latency metrics
		latencyMetrics := latencyTracker.GetMetrics()

		// Calculate uptime
		uptime := time.Since(serverStartTime)

		// Get persistence worker metrics (if available)
		var persistenceMetrics map[string]uint64
		if persistenceWorker != nil {
			persistenceMetrics = persistenceWorker.GetMetrics()
		} else {
			persistenceMetrics = map[string]uint64{}
		}

		// Get worker pool metrics
		var workerPoolMetrics metrics.WorkerPoolMetrics
		if wsClient != nil && wsClient.GetWorkerPoolMonitor() != nil {
			workerPoolMetrics = wsClient.GetWorkerPoolMonitor().GetMetrics()
		}

		// Get data freshness metrics
		var freshnessMetrics metrics.DataFreshnessMetrics
		if wsClient != nil && wsClient.GetFreshnessTracker() != nil {
			freshnessMetrics = wsClient.GetFreshnessTracker().GetMetrics()
		}

		var pipelineMetrics map[string]any
		if pipeline != nil {
			pipelineMetrics = pipeline()
		}

		// Build comprehensive response
		response := ComprehensiveMetricsResponse{
			GoRuntime:         runtimeMetrics,
			Latency:           latencyMetrics,
			WorkerPool:        workerPoolMetrics,
			DataFreshness:     freshnessMetrics,
			Pipeline:          pipelineMetrics,
			GoroutineCount:    runtime.NumGoroutine(),
			PersistenceWorker: persistenceMetrics,
			ServerStartTime:   serverStartTime.Unix(),
			UptimeSeconds:     uptime.Seconds(),
		}

		w.Header().Set("Content-Type", "application/json")
		if err := sonic.ConfigDefault.NewEncoder(w).Encode(response); err != nil {
			http.Error(w, `{"error":"Failed to encode response"}`, http.StatusInternalServerError)
			return
		}
	}
}
