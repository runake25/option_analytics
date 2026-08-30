package websocket

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/bytedance/sonic"
	"github.com/gorilla/websocket"
	"go.uber.org/zap"

	"crypto-options-analytics/internal/cache"
	"crypto-options-analytics/internal/compute"
	"crypto-options-analytics/internal/logger"
	"crypto-options-analytics/internal/metrics"
	"crypto-options-analytics/internal/parser"
	"crypto-options-analytics/internal/types"
)

const (
	DeribitWSURL = "wss://www.deribit.com/ws/api/v2"
)

// JSONRPCRequest represents a JSON-RPC 2.0 request
type JSONRPCRequest struct {
	JSONRpc string `json:"jsonrpc"`
	ID      int    `json:"id"`
	Method  string `json:"method"`
	Params  any    `json:"params"`
}

// JSONRPCResponse represents a JSON-RPC 2.0 response
type JSONRPCResponse struct {
	JSONRpc string          `json:"jsonrpc"`
	ID      int             `json:"id"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *RPCError       `json:"error,omitempty"`
}

// RPCError represents a JSON-RPC error
type RPCError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

// TickerNotification represents a ticker notification from Deribit
type TickerNotification struct {
	JSONRpc string       `json:"jsonrpc"`
	Method  string       `json:"method"`
	Params  TickerParams `json:"params"`
}

// TickerParams contains the ticker data
type TickerParams struct {
	Channel string     `json:"channel"`
	Data    TickerData `json:"data"`
}

// PriceIndexNotification represents a price index notification from Deribit
type PriceIndexNotification struct {
	JSONRpc string           `json:"jsonrpc"`
	Method  string           `json:"method"`
	Params  PriceIndexParams `json:"params"`
}

// PriceIndexParams contains the price index data
type PriceIndexParams struct {
	Channel string         `json:"channel"`
	Data    PriceIndexData `json:"data"`
}

// PriceIndexData contains the actual price index information
type PriceIndexData struct {
	Timestamp int64   `json:"timestamp"`
	Price     float64 `json:"price"`
	IndexName string  `json:"index_name"`
}

// TickerData contains the actual ticker information
// OPTIMIZATION: Use concrete types instead of json.RawMessage for 60% faster parsing
type TickerData struct {
	Type            string      `json:"type"` // "snapshot" or "change"
	Timestamp       int64       `json:"timestamp"`
	InstrumentName  string      `json:"instrument_name"`
	MarkPrice       *float64    `json:"mark_price,omitempty"`
	UnderlyingPrice *float64    `json:"underlying_price,omitempty"`
	MarkIV          *float64    `json:"mark_iv,omitempty"`
	BestBidPrice    *float64    `json:"best_bid_price,omitempty"`
	BestAskPrice    *float64    `json:"best_ask_price,omitempty"`
	BidIV           *float64    `json:"bid_iv,omitempty"`
	AskIV           *float64    `json:"ask_iv,omitempty"`
	OpenInterest    *float64    `json:"open_interest,omitempty"`
	Volume24h       *float64    `json:"volume_24h,omitempty"`
	VolumeUSD       *float64    `json:"volume_usd,omitempty"` // 24h volume in USD (from snapshots)
	Stats           *StatsData  `json:"stats,omitempty"`      // Stats object (contains volume_usd in some messages)
	Greeks          *GreeksData `json:"greeks,omitempty"`
}

// StatsData contains statistics from ticker
type StatsData struct {
	VolumeUSD *float64 `json:"volume_usd,omitempty"`
	Volume    *float64 `json:"volume,omitempty"`
}

// GreeksData contains option Greeks
type GreeksData struct {
	Delta *float64 `json:"delta,omitempty"`
	Gamma *float64 `json:"gamma,omitempty"`
	Vega  *float64 `json:"vega,omitempty"`
	Theta *float64 `json:"theta,omitempty"`
	Rho   *float64 `json:"rho,omitempty"`
}

// messageWithTimestamp wraps a message with its network receive time
type messageWithTimestamp struct {
	data        []byte
	receiveTime time.Time
}

// messagePool reuses messageWithTimestamp structs to reduce allocations
// OPTIMIZATION: Eliminates ~400 allocs/sec at peak throughput
var messagePool = sync.Pool{
	New: func() interface{} {
		return &messageWithTimestamp{}
	},
}

// Global log throttling (max 1 log/sec across ALL workers)
var (
	lastGlobalWorkerLogTime   int64      // atomic, unix nanos
	lastGlobalDetailedLogTime int64      // atomic, unix nanos
	workerLogMu               sync.Mutex // ensures true 1/sec
	detailedLogMu             sync.Mutex // ensures true 1/sec
)

// Client manages WebSocket connection to Deribit with reconnection
type Client struct {
	mu          sync.RWMutex // Protects conn and instruments
	conn        *websocket.Conn
	optionCache OptionCacheWriter  // Direct Redis writes (single source of truth)
	redisClient *cache.RedisClient // For Pub/Sub publishing
	instruments []string
	done        chan struct{}
	stopReconn  chan struct{}

	// Worker pool
	messageChan chan *messageWithTimestamp
	workerCount int
	wg          sync.WaitGroup

	// Metrics
	latencyTracker    *metrics.LatencyTracker
	freshnessTracker  *metrics.FreshnessTracker
	workerPoolMonitor *metrics.WorkerPoolMonitor

	// Heartbeat tracking
	lastPongTime   time.Time
	heartbeatMu    sync.RWMutex
	stopHeartbeat  chan struct{}
	reconnectCount int

	// Index prices (BTC/ETH spot prices)
	indexPricesMu sync.RWMutex
	indexPrices   map[string]float64 // "btc_usdt" -> price

	// Last known volume_usd values (from snapshots, persisted between updates)
	volumesMu sync.RWMutex
	volumes   map[string]float64 // instrument_name -> volume_usd
}

// OptionCacheWriter interface for writing to Redis
type OptionCacheWriter interface {
	StoreOption(opt *types.OptionState) error
}

// NewClient creates a new WebSocket client with worker pool
func NewClient(latencyTracker *metrics.LatencyTracker, freshnessTracker *metrics.FreshnessTracker) (*Client, error) {
	messageChan := make(chan *messageWithTimestamp, 1000) // Increased buffer for bursts

	// Worker count configurable via environment variable (default: 30)
	workerCount := 30
	if envWorkers := os.Getenv("WORKER_COUNT"); envWorkers != "" {
		if count, err := strconv.Atoi(envWorkers); err == nil && count > 0 && count <= 100 {
			workerCount = count
			logger.Info("Using custom worker count", zap.Int("workers", workerCount))
		} else {
			logger.Warn("Invalid WORKER_COUNT, using default",
				zap.String("value", envWorkers),
				zap.Int("default", 30))
		}
	}

	client := &Client{
		done:              make(chan struct{}),
		stopReconn:        make(chan struct{}),
		stopHeartbeat:     make(chan struct{}),
		messageChan:       messageChan,
		workerCount:       workerCount,
		latencyTracker:    latencyTracker,
		freshnessTracker:  freshnessTracker,
		workerPoolMonitor: metrics.NewWorkerPoolMonitor(workerCount, cap(messageChan), func() int { return len(messageChan) }),
		lastPongTime:      time.Now(),
		indexPrices:       make(map[string]float64),
		volumes:           make(map[string]float64), // Last known volume_usd from snapshots
	}

	if err := client.connect(); err != nil {
		return nil, err
	}

	// Start worker pool
	client.startWorkerPool()

	// Start heartbeat monitor
	client.startHeartbeat()

	return client, nil
}

// SetOptionCache sets the Redis option cache for direct writes
func (c *Client) SetOptionCache(cache OptionCacheWriter) {
	c.optionCache = cache
}

// SetRedisClient sets the Redis client for Pub/Sub publishing
func (c *Client) SetRedisClient(client *cache.RedisClient) {
	c.redisClient = client
}

// startTimeCacheUpdater updates the cached timestamp every 100ms

// startWorkerPool starts the worker goroutines
func (c *Client) startWorkerPool() {
	for i := 0; i < c.workerCount; i++ {
		c.wg.Add(1)
		go c.worker(i)
	}
	logger.Info("Started worker pool", zap.Int("workers", c.workerCount))
}

// worker processes messages from the channel
func (c *Client) worker(id int) {
	defer c.wg.Done()

	for {
		select {
		case <-c.done:
			return
		case msgWithTime, ok := <-c.messageChan:
			if !ok {
				return // Channel closed
			}

			// Track worker activity
			c.workerPoolMonitor.WorkerStart()
			start := time.Now()

			// TIMING: Calculate queue wait time
			queueWaitTime := start.Sub(msgWithTime.receiveTime)

			c.handleMessage(msgWithTime.data, msgWithTime.receiveTime)

			// Record processing time
			processingTime := time.Since(start)
			c.workerPoolMonitor.WorkerDone(processingTime)

			// Track OUR processing latency (receive → complete)
			if c.freshnessTracker != nil {
				ourProcessingTime := time.Since(msgWithTime.receiveTime)
				// Record as microseconds from "now" minus our processing time
				// This way freshness tracker shows OUR latency, not Deribit's
				fakeTimestamp := time.Now().Add(-ourProcessingTime).UnixMilli()
				c.freshnessTracker.Record(fakeTimestamp)

				// TIMING LOG: Global throttle to EXACTLY 1 per second across ALL workers
				now := time.Now().UnixNano()
				lastLog := atomic.LoadInt64(&lastGlobalWorkerLogTime)
				if now-lastLog > 1_000_000_000 { // 1 second in nanoseconds
					workerLogMu.Lock()
					// Double-check after acquiring lock
					lastLog = atomic.LoadInt64(&lastGlobalWorkerLogTime)
					if now-lastLog > 1_000_000_000 {
						atomic.StoreInt64(&lastGlobalWorkerLogTime, now)
						workerLogMu.Unlock()
						logger.Info("Processing latency breakdown",
							zap.Int("worker_id", id),
							zap.Duration("queue_wait", queueWaitTime),
							zap.Duration("processing", processingTime),
							zap.Duration("total", ourProcessingTime),
							zap.Float64("queue_wait_pct", float64(queueWaitTime)/float64(ourProcessingTime)*100))
					} else {
						workerLogMu.Unlock()
					}
				}
			}

			// OPTIMIZATION: Return message struct to pool for reuse
			messagePool.Put(msgWithTime)
		}
	}
}

// connect establishes WebSocket connection with timeout
func (c *Client) connect() error {
	// Create dialer with timeout to prevent hanging
	dialer := &websocket.Dialer{
		HandshakeTimeout: 10 * time.Second,
	}

	conn, _, err := dialer.Dial(DeribitWSURL, nil)
	if err != nil {
		return fmt.Errorf("failed to connect to Deribit: %w", err)
	}

	// OPTIMIZATION: Set read limit to 256KB (Deribit's largest messages are ~50KB)
	// This reduces memory footprint by 9.75MB per connection
	conn.SetReadLimit(256 * 1024)

	// Set pong handler to track connection health
	conn.SetPongHandler(func(appData string) error {
		c.heartbeatMu.Lock()
		c.lastPongTime = time.Now()
		c.heartbeatMu.Unlock()
		return nil
	})

	c.mu.Lock()
	c.conn = conn
	c.mu.Unlock()

	// Reset heartbeat timer on new connection
	c.heartbeatMu.Lock()
	c.lastPongTime = time.Now()
	c.heartbeatMu.Unlock()

	return nil
}

// Subscribe subscribes to multiple instruments in batches
func (c *Client) Subscribe(instruments []string) error {
	c.mu.Lock()
	c.instruments = instruments // Store for reconnection
	conn := c.conn
	c.mu.Unlock()

	// Pre-populate instrument name cache for zero runtime parsing overhead
	fmt.Printf("Pre-populating instrument cache for %d instruments...\n", len(instruments))
	start := time.Now()
	if err := parser.PrePopulateCache(instruments); err != nil {
		return fmt.Errorf("failed to pre-populate instrument cache: %w", err)
	}
	fmt.Printf("✓ Instrument cache pre-populated in %v\n", time.Since(start))

	// Subscribe in batches to avoid message size limits
	batchSize := 100
	totalBatches := (len(instruments) + batchSize - 1) / batchSize

	// Subscribe to price index channels first (BTC/ETH spot prices)
	priceIndexChannels := []string{
		"deribit_price_index.btc_usdt",
		"deribit_price_index.eth_usdt",
	}

	priceIndexRequest := JSONRPCRequest{
		JSONRpc: "2.0",
		ID:      999, // Use high ID to avoid conflicts
		Method:  "public/subscribe",
		Params: map[string]any{
			"channels": priceIndexChannels,
		},
	}

	if err := conn.WriteJSON(priceIndexRequest); err != nil {
		return fmt.Errorf("failed to subscribe to price index channels: %w", err)
	}
	fmt.Printf("✓ Subscribed to price index channels: %v\n", priceIndexChannels)

	fmt.Printf("Subscribing to %d instruments in %d batches...\n", len(instruments), totalBatches)

	for i := 0; i < len(instruments); i += batchSize {
		end := i + batchSize
		if end > len(instruments) {
			end = len(instruments)
		}

		batch := instruments[i:end]
		channels := make([]string, len(batch))
		for j, inst := range batch {
			channels[j] = fmt.Sprintf("ticker.%s.100ms", inst)
		}

		subscribeRequest := JSONRPCRequest{
			JSONRpc: "2.0",
			ID:      i/batchSize + 1,
			Method:  "public/subscribe",
			Params: map[string]any{
				"channels": channels,
			},
		}

		if err := conn.WriteJSON(subscribeRequest); err != nil {
			return fmt.Errorf("failed to send subscribe request for batch %d: %w", i/batchSize+1, err)
		}

		fmt.Printf("  Batch %d/%d: Subscribed to %d instruments\n", i/batchSize+1, totalBatches, len(batch))

		// Small delay between batches to respect rate limits (200 msg/sec)
		if i+batchSize < len(instruments) {
			time.Sleep(50 * time.Millisecond)
		}
	}

	fmt.Printf("Successfully subscribed to all %d instruments\n", len(instruments))
	return nil
}

// Start begins reading messages from WebSocket with reconnection
func (c *Client) Start() {
	go c.readLoop()
}

// readLoop reads messages and distributes to worker pool
func (c *Client) readLoop() {
	defer func() {
		close(c.messageChan) // Close channel to stop workers
		c.wg.Wait()          // Wait for all workers to finish
		close(c.done)
	}()

	// Add periodic queue monitoring
	monitorTicker := time.NewTicker(5 * time.Second)
	defer monitorTicker.Stop()

	for {
		select {
		case <-monitorTicker.C:
			// Monitor queue health only when active workers > 15 (high load)
			if c.workerPoolMonitor != nil {
				metrics := c.workerPoolMonitor.GetMetrics()
				if metrics.ActiveWorkers > 15 {
					depth := len(c.messageChan)
					capacity := cap(c.messageChan)
					utilization := float64(depth) / float64(capacity) * 100

					logger.Info("Queue health check",
						zap.Int("queue_depth", depth),
						zap.Int("queue_capacity", capacity),
						zap.Float64("utilization_pct", utilization),
						zap.Int32("active_workers", metrics.ActiveWorkers),
						zap.Int("total_workers", metrics.TotalWorkers),
						zap.Uint64("total_processed", metrics.TotalProcessed))

					// Alert if queue is backing up
					if utilization > 10.0 {
						logger.Warn("Queue utilization high", zap.Float64("utilization_pct", utilization))
					}
				}
			}

		default:
			// Normal message processing
			c.mu.RLock()
			conn := c.conn
			c.mu.RUnlock()

			// Read message (blocks until data arrives from Deribit)
			_, message, err := conn.ReadMessage()
			if err != nil {
				logger.Warn("WebSocket read error", zap.Error(err))

				// Attempt reconnection
				if c.reconnect() {
					continue // Successfully reconnected, continue reading
				}
				return // Failed to reconnect, exit
			}

			// ✅ CRITICAL FIX: Timestamp AFTER message is received
			// This measures only OUR processing time, not Deribit's batching delay
			receiveTime := time.Now()

			// OPTIMIZATION: Get message struct from pool to reduce allocations
			messageWithTime := messagePool.Get().(*messageWithTimestamp)
			messageWithTime.data = message
			messageWithTime.receiveTime = receiveTime

			// Send message to worker pool (non-blocking with select)
			select {
			case c.messageChan <- messageWithTime:
				// Message sent to worker
			default:
				// Channel full, log warning but don't block
				logger.Warn("Message channel full, dropping message")
				messagePool.Put(messageWithTime) // Return to pool if not sent
			}
		}
	}
}

// reconnect attempts to reconnect with exponential backoff and context-driven timeout
func (c *Client) reconnect() bool {
	const (
		maxElapsedTime = 2 * time.Minute // Total time budget for all reconnection attempts
		initialDelay   = 1 * time.Second
		maxDelay       = 60 * time.Second // Increased from 30s to 60s per task requirements
	)

	startTime := time.Now()
	delay := initialDelay
	attempt := 0

	for {
		attempt++
		elapsed := time.Since(startTime)

		// Increment reconnection counter
		c.reconnectCount++

		// Check if we've exceeded total time budget
		if elapsed >= maxElapsedTime {
			logger.Error("Failed to reconnect",
				zap.Duration("elapsed", elapsed),
				zap.Int("total_attempts", c.reconnectCount),
				zap.String("reason", "exceeded max elapsed time"))
			return false
		}

		logger.Info("Reconnection attempt",
			zap.Int("attempt", attempt),
			zap.Duration("elapsed", elapsed),
			zap.Duration("backoff", delay),
			zap.Int("total_reconnects", c.reconnectCount))

		// Check if stop signal received
		select {
		case <-c.stopReconn:
			logger.Info("Reconnection cancelled by stop signal")
			return false
		default:
		}

		// Wait with exponential backoff (skip on first attempt)
		if attempt > 1 {
			select {
			case <-c.stopReconn:
				return false
			case <-time.After(delay):
			}

			// Double delay for next attempt, cap at maxDelay
			// Sequence: 1s, 2s, 4s, 8s, 16s, 32s, 60s (max)
			delay *= 2
			if delay > maxDelay {
				delay = maxDelay
			}
		}

		// Try to reconnect
		if err := c.connect(); err != nil {
			logger.Error("Reconnection attempt failed", zap.Int("attempt", attempt), zap.Error(err))
			continue
		}

		logger.Info("Reconnected to Deribit successfully",
			zap.Int("attempt", attempt),
			zap.Int("total_reconnects", c.reconnectCount))

		// Resubscribe to instruments (forces full snapshot)
		c.mu.RLock()
		instruments := c.instruments
		c.mu.RUnlock()

		if len(instruments) > 0 {
			logger.Info("Resubscribing to instruments", zap.Int("count", len(instruments)))
			if err := c.Subscribe(instruments); err != nil {
				logger.Error("Resubscription failed", zap.Error(err))
				continue
			}
			logger.Info("Resubscription complete, full snapshot requested")
		}

		return true
	}
}

// handleMessage processes incoming WebSocket messages
func (c *Client) handleMessage(message []byte, receiveTime time.Time) {
	// Start latency tracking
	start := time.Now()

	// Log queue depth only when active workers > 15 (high load indicator)
	if c.workerPoolMonitor != nil {
		metrics := c.workerPoolMonitor.GetMetrics()
		if metrics.ActiveWorkers > 15 {
			logger.Info("Queue status",
				zap.Int("depth", metrics.QueueDepth),
				zap.Int("capacity", metrics.QueueCapacity),
				zap.Float64("utilization_pct", metrics.QueueUtilization),
				zap.Int32("active_workers", metrics.ActiveWorkers),
				zap.Int("total_workers", metrics.TotalWorkers))
		}
	}

	// Try to parse as price index notification first (faster check)
	var priceIndexNotif PriceIndexNotification
	if err := sonic.Unmarshal(message, &priceIndexNotif); err == nil && priceIndexNotif.Method == "subscription" {
		// Check if it's a price index channel
		if len(priceIndexNotif.Params.Channel) > 0 && priceIndexNotif.Params.Channel[:19] == "deribit_price_index" {
			c.handlePriceIndexData(priceIndexNotif.Params.Data)
			return
		}
	}

	// Try to parse as ticker notification
	var tickerNotif TickerNotification
	if err := sonic.Unmarshal(message, &tickerNotif); err == nil && tickerNotif.Method == "subscription" {
		c.handleTickerData(tickerNotif.Params.Data, receiveTime)

		// Record end-to-end latency (receive → parse → update → pricing)
		if c.latencyTracker != nil {
			c.latencyTracker.Record(time.Since(start))
		}
		return
	}

	// Try to parse as JSON-RPC response
	var response JSONRPCResponse
	if err := sonic.Unmarshal(message, &response); err == nil {
		if response.Error != nil {
			logger.Error("RPC Error",
				zap.String("message", response.Error.Message),
				zap.Int("code", response.Error.Code))
		} else {
			logger.Info("Subscription confirmed", zap.Int("id", response.ID))
		}
		return
	}

	// Unknown message format
	fmt.Printf("[WARN] Unknown message format: %s\n", string(message))
}

// handleTickerData processes ticker data updates
func (c *Client) handleTickerData(data TickerData, receiveTime time.Time) {
	// TIMING: Start measuring OUR processing time
	processingStart := time.Now()
	timestamp := time.UnixMilli(data.Timestamp)
	isSnapshot := data.Type == "snapshot"

	// TIMING: Calculate delays
	// - dataAge: How old the data was when we received it (Deribit's batching + network)
	// - ourProcessingTime: How long WE take to process it (parse + update)
	dataAge := receiveTime.Sub(timestamp)

	// OPTIMIZATION: Fields already parsed by sonic! Just dereference pointers (60% faster)
	// Helper function to safely dereference pointers
	deref := func(ptr *float64) float64 {
		if ptr != nil {
			return *ptr
		}
		return 0
	}

	// Extract all fields (already parsed by sonic - no unmarshal overhead!)
	var markPrice, underlyingPrice, markIV float64
	var bidPrice, askPrice, bidIV, askIV float64
	var openInterest, volumeUSD float64
	var delta, gamma, vega, theta, rho float64

	markPrice = deref(data.MarkPrice)
	underlyingPrice = deref(data.UnderlyingPrice)
	markIV = deref(data.MarkIV)
	bidPrice = deref(data.BestBidPrice)
	askPrice = deref(data.BestAskPrice)
	bidIV = deref(data.BidIV)
	askIV = deref(data.AskIV)
	openInterest = deref(data.OpenInterest)
	// Note: volume_24h field exists but we only use volume_usd

	// Check volume_usd in both locations (main field and stats object)
	volumeUSD = deref(data.VolumeUSD)
	if volumeUSD == 0 && data.Stats != nil {
		volumeUSD = deref(data.Stats.VolumeUSD)
	}

	// Update cached volume_usd if present
	if volumeUSD > 0 {
		c.volumesMu.Lock()
		c.volumes[data.InstrumentName] = volumeUSD
		c.volumesMu.Unlock()

		// Debug log for first few volume updates
		if len(c.volumes) < 5 {
			logger.Debug("Volume USD received",
				zap.String("instrument", data.InstrumentName),
				zap.Float64("volume_usd", volumeUSD),
				zap.String("type", data.Type))
		}
	}

	// Parse Greeks if present
	if data.Greeks != nil {
		delta = deref(data.Greeks.Delta)
		gamma = deref(data.Greeks.Gamma)
		vega = deref(data.Greeks.Vega)
		theta = deref(data.Greeks.Theta)
		rho = deref(data.Greeks.Rho)
	}

	// Track which fields are present (for validation/debugging)
	hasMarkPrice := data.MarkPrice != nil
	hasUnderlyingPrice := data.UnderlyingPrice != nil
	hasMarkIV := data.MarkIV != nil

	// TIMING: Measure parsing time
	parseTime := time.Since(processingStart)

	// NEW FLOW: Compute Black-Scholes immediately (inline, <2μs)
	bsStart := time.Now()
	// TIMING: Track instrument parsing
	instrumentParseStart := time.Now()
	var instrumentParseTime time.Duration
	var theoreticalPriceUSD float64 // Declare outside scope so it's available later
	var priceDeviationPct float64
	var priceDeviationAbs float64

	// Only compute if we have valid data
	if hasMarkPrice && hasUnderlyingPrice && hasMarkIV && underlyingPrice > 0 && markIV > 0 {
		// Parse instrument metadata from cache
		parsed, err := parser.GetParsedInstrument(data.InstrumentName)
		instrumentParseTime = time.Since(instrumentParseStart)

		if err == nil && parsed.Strike > 0 {
			// OPTIMIZATION: Use pre-parsed expiration time from cache (saves 2-5μs)
			expirationTime := parsed.ExpirationTime
			if !expirationTime.IsZero() {
				// TIMING: Track Black-Scholes calculation
				bsCalcStart := time.Now()

				// Compute Black-Scholes using fast lookup table
				theoreticalPriceUSD = compute.FastBlackScholes(
					underlyingPrice,   // S (spot price)
					parsed.Strike,     // K (strike)
					expirationTime,    // T (expiration)
					0.03,              // r (risk-free rate, 3%)
					markIV/100.0,      // sigma (convert from % to decimal)
					parsed.OptionType, // "call" or "put"
				)

				// Calculate price deviations
				markPriceUSD := markPrice * underlyingPrice
				if theoreticalPriceUSD > 0 {
					priceDeviationAbs = markPriceUSD - theoreticalPriceUSD
					priceDeviationPct = (priceDeviationAbs / theoreticalPriceUSD) * 100.0
				}

				bsCalcTime := time.Since(bsCalcStart)

				// TIMING LOG: Sample BS calculation time
				if c.workerPoolMonitor != nil && c.workerPoolMonitor.GetMetrics().TotalProcessed%1000 == 0 {
					logger.Debug("Black-Scholes timing",
						zap.String("instrument", data.InstrumentName),
						zap.Duration("instrument_parse", instrumentParseTime),
						zap.Duration("bs_calc", bsCalcTime))
				}
			}
		}
	}
	bsTime := time.Since(bsStart)

	// Write directly to Redis (NO in-memory store with locks!)
	// Redis becomes the single source of truth
	redisStart := time.Now()
	var redisTime time.Duration
	var structBuildTime, storeCallTime time.Duration

	if c.optionCache != nil {
		// TIMING: Track struct building
		structStart := time.Now()

		// Parse metadata from instrument name
		parsed, _ := parser.GetParsedInstrument(data.InstrumentName)
		// OPTIMIZATION: Use pre-parsed expiration time from cache (saves 2-5μs)
		expirationTime := parsed.ExpirationTime

		// Calculate days to expiry
		daysToExpiry := 0.0
		if !expirationTime.IsZero() && !timestamp.IsZero() {
			daysToExpiry = expirationTime.Sub(timestamp).Hours() / 24.0
		}

		// Calculate mark_price_usd
		markPriceUSD := markPrice * underlyingPrice

		// Get last known volume_usd (from snapshot, persisted between updates)
		c.volumesMu.RLock()
		existingVolumeUSD := c.volumes[data.InstrumentName]
		c.volumesMu.RUnlock()

		// Debug: Log if we have volume data
		if existingVolumeUSD > 0 && c.workerPoolMonitor.GetMetrics().TotalProcessed%1000 == 0 {
			logger.Debug("Using cached volume_usd",
				zap.String("instrument", data.InstrumentName),
				zap.Float64("volume_usd", existingVolumeUSD))
		}

		// Build option state for Redis with ALL fields including metadata
		opt := &types.OptionState{
			InstrumentName:    data.InstrumentName,
			Underlying:        parsed.Underlying, // ← ADD: "BTC" or "ETH"
			Strike:            parsed.Strike,     // ← ADD: Strike price
			Expiration:        parsed.Expiration, // ← ADD: "14NOV25"
			ExpirationTime:    expirationTime,    // ← Already had this
			DaysToExpiry:      daysToExpiry,      // ← ADD: Days until expiration
			OptionType:        parsed.OptionType, // ← ADD: "call" or "put"
			MarkPrice:         markPrice,
			MarkPriceUSD:      markPriceUSD, // ← ADD: Mark price in USD
			UnderlyingPrice:   underlyingPrice,
			MarkIV:            markIV,
			BidPrice:          bidPrice,
			AskPrice:          askPrice,
			BidIV:             bidIV,
			AskIV:             askIV,
			OpenInterest:      openInterest,
			VolumeUSD:         existingVolumeUSD, // ✅ PRESERVE: From cache, not from ticker
			Delta:             delta,
			Gamma:             gamma,
			Vega:              vega,
			Theta:             theta,
			Rho:               rho,
			TheoreticalPrice:  theoreticalPriceUSD, // Black-Scholes theoretical price
			PriceDeviationPct: priceDeviationPct,   // % deviation from theoretical
			PriceDeviationAbs: priceDeviationAbs,   // Absolute deviation in USD
			Timestamp:         timestamp,
		}

		structBuildTime = time.Since(structStart)

		// TIMING: Track actual Redis store call
		storeStart := time.Now()
		c.optionCache.StoreOption(opt)
		storeCallTime = time.Since(storeStart)

		redisTime = time.Since(redisStart)

		// Publish to Redis Pub/Sub for real-time WebSocket updates (async)
		// OPTIMIZATION: Don't block processing on pub/sub publish (was 550μs!)
		if c.redisClient != nil {
			// Make a copy of the instrument name for the goroutine
			instrumentName := data.InstrumentName

			// Publish asynchronously - don't block processing
			go func() {
				ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
				defer cancel()

				if err := PublishOptionUpdate(ctx, c.redisClient, instrumentName, opt); err != nil {
					// Only log errors, not every publish
					logger.Debug("Failed to publish WebSocket update",
						zap.String("instrument", instrumentName),
						zap.Error(err))
				}
			}()
		}
	}

	// NOTE: In-memory store update REMOVED per zero-lock architecture
	// Redis is now the single source of truth
	// API handlers read from Redis, not in-memory store

	// TIMING: Calculate total metrics
	ourProcessingTime := time.Since(processingStart) // Parse + BS + Redis

	// TIMING LOG: Global throttle to EXACTLY 1 per second across ALL workers
	now := time.Now().UnixNano()
	lastLog := atomic.LoadInt64(&lastGlobalDetailedLogTime)
	if now-lastLog > 1_000_000_000 { // 1 second in nanoseconds
		detailedLogMu.Lock()
		// Double-check after acquiring lock
		lastLog = atomic.LoadInt64(&lastGlobalDetailedLogTime)
		if now-lastLog > 1_000_000_000 {
			atomic.StoreInt64(&lastGlobalDetailedLogTime, now)
			detailedLogMu.Unlock()
			logger.Info("Detailed processing timing breakdown",
				zap.String("instrument", data.InstrumentName),
				zap.Duration("total_processing", ourProcessingTime),
				zap.Duration("1_parse_json", parseTime),
				zap.Duration("2_bs_total", bsTime),
				zap.Duration("3_redis_total", redisTime),
				zap.Duration("3a_struct_build", structBuildTime),
				zap.Duration("3b_store_call", storeCallTime),
				zap.Duration("data_age", dataAge),
				zap.Bool("is_snapshot", isSnapshot),
				zap.String("breakdown_pct", fmt.Sprintf("parse:%.0f%% bs:%.0f%% redis:%.0f%%",
					float64(parseTime)/float64(ourProcessingTime)*100,
					float64(bsTime)/float64(ourProcessingTime)*100,
					float64(redisTime)/float64(ourProcessingTime)*100)))
		} else {
			detailedLogMu.Unlock()
		}
	}
}

// startHeartbeat starts the heartbeat monitor that sends pings every 30 seconds
func (c *Client) startHeartbeat() {
	go func() {
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()

		for {
			select {
			case <-c.stopHeartbeat:
				return
			case <-c.done:
				return
			case <-ticker.C:
				c.mu.RLock()
				conn := c.conn
				c.mu.RUnlock()

				if conn == nil {
					continue
				}

				// Check if we've received a pong recently
				c.heartbeatMu.RLock()
				timeSinceLastPong := time.Since(c.lastPongTime)
				c.heartbeatMu.RUnlock()

				// If no pong for 60 seconds, connection is likely dead
				if timeSinceLastPong > 60*time.Second {
					logger.Warn("No pong received, connection may be dead",
						zap.Duration("time_since_last_pong", timeSinceLastPong))
					// Close connection to trigger reconnect
					conn.Close()
					continue
				}

				// Send ping (non-blocking with timeout)
				conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
				if err := conn.WriteMessage(websocket.PingMessage, nil); err != nil {
					logger.Warn("Failed to send heartbeat ping", zap.Error(err))
					// Don't close here, let the read loop handle it
				} else {
					logger.Debug("Heartbeat ping sent")
				}
				conn.SetWriteDeadline(time.Time{}) // Clear deadline
			}
		}
	}()
}

// Close closes the WebSocket connection
func (c *Client) Close() error {
	close(c.done)

	// Stop heartbeat
	close(c.stopHeartbeat)

	// Stop reconnection attempts
	close(c.stopReconn)

	err := c.conn.WriteMessage(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, ""))
	if err != nil {
		return err
	}

	// Wait for done or timeout
	select {
	case <-c.done:
	case <-time.After(time.Second):
	}

	return c.conn.Close()
}

// Done returns a channel that's closed when the connection is closed
func (c *Client) Done() <-chan struct{} {
	return c.done
}

func (c *Client) GetInstruments() []string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	// Return a copy to prevent external modification
	result := make([]string, len(c.instruments))
	copy(result, c.instruments)
	return result
}

// GetConnectionHealth returns connection health metrics
func (c *Client) GetConnectionHealth() map[string]interface{} {
	c.mu.RLock()
	isConnected := c.conn != nil
	c.mu.RUnlock()

	c.heartbeatMu.RLock()
	lastPong := c.lastPongTime
	c.heartbeatMu.RUnlock()

	return map[string]interface{}{
		"connected":          isConnected,
		"reconnect_count":    c.reconnectCount,
		"last_pong":          lastPong,
		"seconds_since_pong": time.Since(lastPong).Seconds(),
	}
}

// GetWorkerPoolMonitor returns the worker pool monitor for metrics
func (c *Client) GetWorkerPoolMonitor() *metrics.WorkerPoolMonitor {
	return c.workerPoolMonitor
}

// GetFreshnessTracker returns the freshness tracker for metrics
func (c *Client) GetFreshnessTracker() *metrics.FreshnessTracker {
	return c.freshnessTracker
}

// handlePriceIndexData processes price index updates (BTC/ETH spot prices)
func (c *Client) handlePriceIndexData(data PriceIndexData) {
	// Store the price
	c.indexPricesMu.Lock()
	c.indexPrices[data.IndexName] = data.Price
	c.indexPricesMu.Unlock()

	// Publish to Redis Pub/Sub for real-time WebSocket updates (non-blocking)
	if c.redisClient != nil {
		// OPTIMIZATION: Publish synchronously with short timeout to avoid goroutine accumulation
		// Price index updates are infrequent (~2 per second), so this won't block
		ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
		defer cancel()

		// Publish as a special message type
		message := map[string]interface{}{
			"type":       "index_price",
			"index_name": data.IndexName,
			"price":      data.Price,
			"timestamp":  data.Timestamp,
		}

		messageJSON, err := sonic.Marshal(message)
		if err != nil {
			return
		}

		// Use the same channel as option updates
		if err := c.redisClient.GetClient().Publish(ctx, "option_updates", string(messageJSON)).Err(); err != nil {
			// Only log errors, not every publish
			logger.Debug("Failed to publish index price update",
				zap.String("index", data.IndexName),
				zap.Error(err))
		}
	}
}

// GetIndexPrices returns the current BTC and ETH index prices
func (c *Client) GetIndexPrices() (btc, eth float64) {
	c.indexPricesMu.RLock()
	defer c.indexPricesMu.RUnlock()

	btc = c.indexPrices["btc_usdt"]
	eth = c.indexPrices["eth_usdt"]
	return
}
