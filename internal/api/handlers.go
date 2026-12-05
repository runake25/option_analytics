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

// GetOptionsHandler returns the live option chain, optionally filtered.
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

// GetMetricsHandler returns comprehensive performance metrics
func GetMetricsHandler(runtimeMonitor *metrics.RuntimeMonitor, latencyTracker *metrics.LatencyTracker, freshnessTracker *metrics.FreshnessTracker, pipeline func() map[string]any, persistenceWorker PersistenceWorkerMetrics, serverStartTime time.Time) http.HandlerFunc {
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

		freshnessMetrics := freshnessTracker.GetMetrics()

		var pipelineMetrics map[string]any
		if pipeline != nil {
			pipelineMetrics = pipeline()
		}

		// Build comprehensive response
		response := ComprehensiveMetricsResponse{
			GoRuntime:         runtimeMetrics,
			Latency:           latencyMetrics,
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
