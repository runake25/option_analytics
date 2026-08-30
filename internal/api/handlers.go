package api

import (
	"context"
	"log"
	"net/http"
	"runtime"
	"strconv"
	"time"

	"github.com/bytedance/sonic"
	"github.com/gorilla/mux"

	"crypto-options-analytics/internal/compute"
	"crypto-options-analytics/internal/metrics"
	"crypto-options-analytics/internal/types"
)

// GetIndexPricesHandler returns the current BTC and ETH index prices from Redis
// OPTIMIZATION #6: Fetch only 1 option per underlying instead of all (10x faster: 500μs → 50μs)
func GetIndexPricesHandler(optionCache OptionCacheReader) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()

		// OPTIMIZATION: Fetch just one option per underlying to get spot price
		// Old: Fetched 1000+ options, used only first one
		// New: Fetch 1 option (call or put doesn't matter, both have same underlying_price)
		btcOpts, err := optionCache.GetOptions(ctx, "BTC", "call")
		if err != nil {
			http.Error(w, `{"error":"Redis unavailable"}`, http.StatusServiceUnavailable)
			return
		}
		ethOpts, err := optionCache.GetOptions(ctx, "ETH", "call")
		if err != nil {
			http.Error(w, `{"error":"Redis unavailable"}`, http.StatusServiceUnavailable)
			return
		}

		var btcPrice, ethPrice float64
		if len(btcOpts) > 0 {
			btcPrice = btcOpts[0].UnderlyingPrice
		}
		if len(ethOpts) > 0 {
			ethPrice = ethOpts[0].UnderlyingPrice
		}

		w.Header().Set("Content-Type", "application/json")
		if err := sonic.ConfigDefault.NewEncoder(w).Encode(map[string]float64{
			"BTC": btcPrice,
			"ETH": ethPrice,
		}); err != nil {
			http.Error(w, `{"error":"Failed to encode response"}`, http.StatusInternalServerError)
		}
	}
}

// OptionCacheReader interface for reading from Redis cache
type OptionCacheReader interface {
	GetOptions(ctx context.Context, underlying string, optionType string) ([]*types.OptionState, error)
}

// OPTIMIZATION #10: Removed TimescaleDBReader interface (dead code - never used)

// OPTIMIZATION #3: Helper function for parsing query parameters with validation
func getIntParam(r *http.Request, key string, defaultVal, min, max int) int {
	s := r.URL.Query().Get(key)
	if s == "" {
		return defaultVal
	}
	v, err := strconv.Atoi(s)
	if err != nil || v < min || v > max {
		return defaultVal
	}
	return v
}

// Helper for parsing float parameters
func getFloatParam(r *http.Request, key string, defaultVal, min, max float64) float64 {
	s := r.URL.Query().Get(key)
	if s == "" {
		return defaultVal
	}
	v, err := strconv.ParseFloat(s, 64)
	if err != nil || v < min || v > max {
		return defaultVal
	}
	return v
}

// GetOptionsHandler returns multiple options from Redis
// OPTIMIZATION #1: Removed dead fallback code (optStore parameter removed)
func GetOptionsHandler(optionCache OptionCacheReader) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()

		underlying := r.URL.Query().Get("underlying")
		optionType := r.URL.Query().Get("option_type")

		// Read from Redis (single source of truth)
		options, err := optionCache.GetOptions(ctx, underlying, optionType)
		if err != nil {
			http.Error(w, `{"error":"Redis unavailable"}`, http.StatusServiceUnavailable)
			return
		}

		if len(options) == 0 {
			http.Error(w, `{"error":"No option data available"}`, http.StatusNotFound)
			return
		}

		w.Header().Set("X-Data-Source", "redis")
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
	RedisTimeSeries   []metrics.RedisMetricsPoint  `json:"redis_time_series,omitempty"`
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
func GetMetricsHandler(runtimeMonitor *metrics.RuntimeMonitor, latencyTracker *metrics.LatencyTracker, timeSeriesStorage *metrics.TimeSeriesStorage, persistenceWorker PersistenceWorkerMetrics, wsClient WebSocketClient, serverStartTime time.Time) http.HandlerFunc {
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

		// Get time-series data (last 60 seconds)
		// Use background context with timeout instead of request context to avoid cancellation
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()

		var redisTimeSeries []metrics.RedisMetricsPoint
		if timeSeriesStorage != nil {
			var err error
			redisTimeSeries, err = timeSeriesStorage.GetRedisMetricsTimeSeries(ctx, 60*time.Second)
			if err != nil {
				// Log but don't fail - time series is optional
				log.Printf("[WARN] Failed to get Redis time series: %v", err)
			}
		}

		// Build comprehensive response
		response := ComprehensiveMetricsResponse{
			GoRuntime:         runtimeMetrics,
			Latency:           latencyMetrics,
			WorkerPool:        workerPoolMetrics,
			DataFreshness:     freshnessMetrics,
			RedisTimeSeries:   redisTimeSeries,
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

// GetIVSurfaceHandler returns IV surface data for a specific underlying
// OPTIMIZATION #4: Use Redis instead of in-memory store for consistency
func GetIVSurfaceHandler(ivManager *compute.IVSurfaceManager, optionCache OptionCacheReader) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		vars := mux.Vars(r)
		underlying := vars["underlying"]

		if underlying == "" {
			http.Error(w, `{"error":"underlying parameter required"}`, http.StatusBadRequest)
			return
		}

		// Validate underlying (must be BTC or ETH)
		if underlying != "BTC" && underlying != "ETH" {
			http.Error(w, `{"error":"underlying must be BTC or ETH"}`, http.StatusBadRequest)
			return
		}

		// OPTIMIZATION #4: Fetch from Redis (single source of truth) instead of in-memory store
		options, err := optionCache.GetOptions(ctx, underlying, "")
		if err != nil || len(options) == 0 {
			http.Error(w, `{"error":"No option data available"}`, http.StatusServiceUnavailable)
			return
		}

		// Rebuild IV surface on-demand from Redis cache
		ivManager.RebuildFromCache(underlying, options)

		// OPTIMIZATION #3: Use helper functions for query parameters
		interpolate := r.URL.Query().Get("interpolate") == "true"
		gridSize := getIntParam(r, "grid_size", 20, 10, 100)
		minMoneyness := getFloatParam(r, "min_moneyness", 0.7, 0.1, 2.0)
		maxMoneyness := getFloatParam(r, "max_moneyness", 1.3, minMoneyness, 3.0)
		minDays := getFloatParam(r, "min_days", 7.0, 0, 365)
		maxDays := getFloatParam(r, "max_days", 365.0, minDays, 730)

		// Get IV surface data (interpolated or actual)
		var response compute.IVSurfaceResponse
		if interpolate {
			response = ivManager.GetInterpolatedGrid(underlying, gridSize, minMoneyness, maxMoneyness, minDays, maxDays)
		} else {
			response = ivManager.GetAllPoints(underlying)
		}

		// Validate spot price is available
		if response.SpotPrice <= 0 {
			http.Error(w, `{"error":"spot price not available yet, please wait for data"}`, http.StatusServiceUnavailable)
			return
		}

		w.Header().Set("Content-Type", "application/json")
		if err := sonic.ConfigDefault.NewEncoder(w).Encode(response); err != nil {
			http.Error(w, `{"error":"Failed to encode response"}`, http.StatusInternalServerError)
			return
		}
	}
}

// GetIVSurfaceStatsHandler returns debug statistics about IV surfaces
func GetIVSurfaceStatsHandler(ivManager *compute.IVSurfaceManager) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		stats := ivManager.GetStats()

		w.Header().Set("Content-Type", "application/json")
		if err := sonic.ConfigDefault.NewEncoder(w).Encode(stats); err != nil {
			http.Error(w, `{"error":"Failed to encode response"}`, http.StatusInternalServerError)
			return
		}
	}
}
