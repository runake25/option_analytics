package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"math"
	"net/http"
	"net/http/pprof"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/gorilla/mux"
	"go.uber.org/zap"

	"crypto-options-analytics/internal/api"
	"crypto-options-analytics/internal/database"
	"crypto-options-analytics/internal/feed"
	"crypto-options-analytics/internal/live"
	"crypto-options-analytics/internal/logger"
	"crypto-options-analytics/internal/metrics"
	"crypto-options-analytics/internal/model"
	"crypto-options-analytics/internal/state"
	"crypto-options-analytics/internal/websocket"
)

var serverStartTime = time.Now()

// restCacheTTL bounds how often an identical REST response is re-encoded.
const restCacheTTL = time.Second

func main() {
	if err := logger.Init(os.Getenv("ENV") != "production"); err != nil {
		log.Fatalf("logger: %v", err)
	}
	defer logger.Sync()

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	cfg := feed.Config{
		Currencies:        envList("CURRENCIES", "BTC,ETH"),
		ExpiryMonths:      envInt("EXPIRY_MONTHS", 0),
		MaxStrikeDistance: envFloat("MAX_STRIKE_DISTANCE", 0),
		UniverseRefresh:   envDuration("UNIVERSE_REFRESH", 10*time.Minute),
		Shards:            envInt("FEED_SHARDS", 4),
		// A relay can sit in the path to inject failures (see tools/chaos).
		WSURL: os.Getenv("DERIBIT_WS_URL"),
	}
	// The minimum gap between batches: a batch goes out as soon as there are changes.
	publishInterval := envDuration("PUBLISH_INTERVAL", 25*time.Millisecond)
	persistInterval := envDuration("PERSIST_INTERVAL", time.Minute)
	logger.Log.Info("Starting Crypto Options Analytics Platform",
		zap.Strings("currencies", cfg.Currencies),
		zap.Int("feed_shards", cfg.Shards),
		zap.Duration("publish_interval", publishInterval),
		zap.Duration("persist_interval", persistInterval))

	// --- Optional dependency --------------------------------------------------
	// Retry for a bounded time: the database container may still be running its first-boot init.
	timescaleDB, err := database.ConnectWithRetry(context.Background(), envDuration("TIMESCALEDB_CONNECT_WAIT", 15*time.Second))
	if err != nil {
		logger.Log.Warn("TimescaleDB unavailable, history disabled", zap.Error(err))
		timescaleDB = nil
	} else {
		defer timescaleDB.Close()
	}

	// --- Live pipeline: Deribit -> store -> publisher -> /ws hub ---
	store := state.New()

	latencyTracker := metrics.NewLatencyTracker(10000)
	freshnessTracker := metrics.NewFreshnessTracker(5000)
	deribitFeed := feed.New(cfg, store, latencyTracker, freshnessTracker)
	// One attempt up front so the first clients get a full chain. If Deribit is
	// unreachable the service starts anyway: Run keeps retrying, readiness stays
	// 503 until data flows, and HTTP serves throughout.
	if err := deribitFeed.LoadUniverse(); err != nil {
		logger.Log.Warn("Deribit unreachable at start, serving while the feed retries", zap.Error(err))
	}
	go deribitFeed.Run(ctx)

	wsServer := websocket.NewWSServer()
	wsServer.SetOptionCache(store)
	wsServer.Start()
	defer wsServer.Stop()

	publisher := live.NewPublisher(store, wsServer.Broadcast, publishInterval)
	go publisher.Run(ctx)

	var persistenceWorker *database.PersistenceWorker
	if timescaleDB != nil {
		persistenceWorker = database.NewPersistenceWorker(store, timescaleDB, persistInterval)
		persistenceWorker.Start()
		defer persistenceWorker.Stop()
	}

	// --- Bates model calibration (background, never blocks the live path) -------
	calibrator := model.NewCalibrator(store, []string{"BTC", "ETH"}, envDuration("MODEL_INTERVAL", 15*time.Second))
	go calibrator.Run(ctx)

	// --- HTTP ------------------------------------------------------------------
	router := mux.NewRouter()
	router.HandleFunc("/api/options", api.GetOptionsHandler(store)).Methods("GET")
	router.HandleFunc("/api/index-prices", api.GetIndexPricesHandler(store)).Methods("GET")
	router.HandleFunc("/api/model/{underlying}", api.GetModelHandler(calibrator)).Methods("GET")

	var pwMetrics api.PersistenceWorkerMetrics
	if persistenceWorker != nil {
		pwMetrics = persistenceWorker
	}
	pipeline := func() map[string]any {
		return map[string]any{
			"feed":       deribitFeed.Status(),
			"publisher":  publisher.Metrics(),
			"clients":    wsServer.GetClientCount(),
			"ws_resyncs": wsServer.Resyncs(),
		}
	}
	router.HandleFunc("/api/metrics", api.GetMetricsHandler(metrics.NewRuntimeMonitor(), latencyTracker, freshnessTracker, pipeline, pwMetrics, serverStartTime)).Methods("GET")

	if timescaleDB != nil {
		router.HandleFunc("/api/history/{instrument_name}", api.GetHistoricalDataHandler(timescaleDB.Pool)).Methods("GET")
	}

	// Liveness: the process is up and can serve. It never depends on an
	// optional component, so a database outage cannot get the backend restarted.
	router.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	}).Methods("GET", "HEAD")

	// Readiness: fresh Deribit data is flowing. TimescaleDB is reported but
	// optional (history disappears without it, live data does not).
	router.HandleFunc("/health/ready", func(w http.ResponseWriter, r *http.Request) {
		feedStatus := deribitFeed.Status()
		age, _ := feedStatus["data_age_seconds"].(float64)
		fresh := deribitFeed.Connected() && age >= 0 && age < 30
		pingCtx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		checks := map[string]string{"deribit": map[bool]string{true: "healthy", false: "stale or disconnected"}[fresh]}
		switch {
		case timescaleDB == nil:
			checks["timescaledb"] = "not configured"
		case timescaleDB.Pool.Ping(pingCtx) != nil:
			checks["timescaledb"] = "down"
		default:
			checks["timescaledb"] = "ok"
		}
		status := http.StatusOK
		if !fresh {
			status = http.StatusServiceUnavailable
		}
		writeJSON(w, status, map[string]any{"ready": fresh, "checks": checks, "feed": feedStatus})
	}).Methods("GET", "HEAD")

	router.HandleFunc("/ws", wsServer.HandleWebSocket)

	// Live data changes every publish interval, but a full /api/options is ~760 KB
	// to encode, so REST responses are cached for a fixed second.
	router.Use(api.CacheMiddleware(api.NewResponseCache(restCacheTTL)))
	// CORS wraps the whole router rather than router.Use: mux runs Use middleware only for a matched
	// route, and every route is GET-only, so a preflight OPTIONS would get 405 without CORS headers.

	if os.Getenv("ENABLE_PPROF") == "true" {
		logger.Log.Warn("pprof enabled on /debug/pprof/ — do not expose publicly")
		router.HandleFunc("/debug/pprof/", pprof.Index)
		router.HandleFunc("/debug/pprof/profile", pprof.Profile)
		router.HandleFunc("/debug/pprof/trace", pprof.Trace)
		router.PathPrefix("/debug/pprof/").HandlerFunc(pprof.Index)
	}

	httpServer := &http.Server{Addr: envOr("HTTP_ADDR", ":8080"), Handler: api.CORSMiddleware(router), ReadHeaderTimeout: 10 * time.Second}
	go func() {
		logger.Log.Info("HTTP server listening", zap.String("addr", httpServer.Addr))
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("http: %v", err)
		}
	}()

	<-ctx.Done()
	logger.Log.Info("Shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = httpServer.Shutdown(shutdownCtx)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func envList(key, def string) []string {
	var out []string
	for _, s := range strings.Split(envOr(key, def), ",") {
		if s = strings.TrimSpace(s); s != "" {
			out = append(out, strings.ToUpper(s))
		}
	}
	return out
}

func envInt(key string, def int) int {
	if v, err := strconv.Atoi(os.Getenv(key)); err == nil {
		return v
	}
	return def
}

func envFloat(key string, def float64) float64 {
	if v, err := strconv.ParseFloat(os.Getenv(key), 64); err == nil && !math.IsNaN(v) && !math.IsInf(v, 0) {
		return v
	}
	return def
}

func envDuration(key string, def time.Duration) time.Duration {
	if v, err := time.ParseDuration(os.Getenv(key)); err == nil && v > 0 {
		return v
	}
	return def
}

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}
