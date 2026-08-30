package cache

import (
	"context"
	"fmt"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	lru "github.com/hashicorp/golang-lru/v2"
	"github.com/redis/go-redis/v9"

	"crypto-options-analytics/internal/parser"
	"crypto-options-analytics/internal/types"
)

// OPTIMIZATION #7: Pool for field maps to eliminate allocations (~400/sec)
var fieldMapPool = sync.Pool{
	New: func() interface{} {
		return make(map[string]interface{}, 21) // Pre-allocate capacity for 21 fields
	},
}

// L1 Cache configuration constants
const (
	L1CacheSize = 1024            // Top 1024 options (covers 99%+ of queries for 1000 total options)
	L1CacheTTL  = 1 * time.Second // Refresh every 1 second
)

// L1CacheEntry wraps the option with TTL tracking
type L1CacheEntry struct {
	Option    *types.OptionState
	Timestamp time.Time
	TTL       time.Duration
}

type CacheStats struct {
	reads       atomic.Uint64
	writes      atomic.Uint64
	hits        atomic.Uint64
	misses      atomic.Uint64
	bytesCached atomic.Uint64

	// Latency tracking (microseconds)
	totalReadLatencyUs  atomic.Uint64
	totalWriteLatencyUs atomic.Uint64
	maxReadLatencyUs    atomic.Uint64
	maxWriteLatencyUs   atomic.Uint64

	// Data freshness (milliseconds since last update)
	lastUpdateTime atomic.Int64 // Unix timestamp in milliseconds

	// Error tracking
	readErrors  atomic.Uint64
	writeErrors atomic.Uint64
}

// OptionCache provides Redis-first storage with L1 in-memory cache
// OPTIMIZATION: Three-tier lookup (L1 → Redis → miss)
// L1 cache: 250 entries, 1-second TTL, ~5μs lookup
// Redis: Full dataset, ~30-400μs lookup
type OptionCache struct {
	redis        *RedisClient
	batcher      *RedisBatcher
	stats        CacheStats
	fieldMapPool *sync.Pool

	// OPTIMIZATION: L1 in-memory cache for hot options
	l1Cache  *lru.Cache[string, *L1CacheEntry]
	l1Mu     sync.RWMutex
	l1Hits   atomic.Uint64
	l1Misses atomic.Uint64
	l1Evicts atomic.Uint64
}

func (s *CacheStats) RecordRead(hit bool, latencyUs uint64) {
	s.reads.Add(1)
	if hit {
		s.hits.Add(1)
	} else {
		s.misses.Add(1)
	}

	// Track latency
	s.totalReadLatencyUs.Add(latencyUs)

	// Update max latency (lock-free compare-and-swap)
	for {
		current := s.maxReadLatencyUs.Load()
		if latencyUs <= current {
			break
		}
		if s.maxReadLatencyUs.CompareAndSwap(current, latencyUs) {
			break
		}
	}
}

func (s *CacheStats) RecordWrite(bytes uint64, latencyUs uint64) {
	s.writes.Add(1)
	s.bytesCached.Store(bytes)
	s.lastUpdateTime.Store(time.Now().UnixMilli())

	// Track latency
	s.totalWriteLatencyUs.Add(latencyUs)

	// Update max latency
	for {
		current := s.maxWriteLatencyUs.Load()
		if latencyUs <= current {
			break
		}
		if s.maxWriteLatencyUs.CompareAndSwap(current, latencyUs) {
			break
		}
	}
}

func (s *CacheStats) RecordReadError() {
	s.readErrors.Add(1)
}

func (s *CacheStats) RecordWriteError() {
	s.writeErrors.Add(1)
}

func (s *CacheStats) GetMetrics() map[string]interface{} {
	totalReads := s.reads.Load()
	totalWrites := s.writes.Load()
	totalHits := s.hits.Load()

	// Hit rate
	hitRate := float64(0)
	if totalReads > 0 {
		hitRate = 100.0 * float64(totalHits) / float64(totalReads)
	}

	// Average latencies (microseconds)
	avgReadLatencyUs := float64(0)
	if totalReads > 0 {
		avgReadLatencyUs = float64(s.totalReadLatencyUs.Load()) / float64(totalReads)
	}

	avgWriteLatencyUs := float64(0)
	if totalWrites > 0 {
		avgWriteLatencyUs = float64(s.totalWriteLatencyUs.Load()) / float64(totalWrites)
	}

	// Data freshness (milliseconds since last update)
	lastUpdate := s.lastUpdateTime.Load()
	freshnessMs := int64(0)
	if lastUpdate > 0 {
		freshnessMs = time.Now().UnixMilli() - lastUpdate
	}

	// Error rates
	readErrorRate := float64(0)
	if totalReads > 0 {
		readErrorRate = 100.0 * float64(s.readErrors.Load()) / float64(totalReads)
	}

	writeErrorRate := float64(0)
	if totalWrites > 0 {
		writeErrorRate = 100.0 * float64(s.writeErrors.Load()) / float64(totalWrites)
	}

	return map[string]interface{}{
		// Volume metrics
		"total_reads":  totalReads,
		"total_writes": totalWrites,
		"total_hits":   totalHits,
		"total_misses": s.misses.Load(),

		// Performance metrics (CRITICAL FOR QUANT)
		"hit_rate_pct":         hitRate,
		"avg_read_latency_us":  avgReadLatencyUs,
		"avg_write_latency_us": avgWriteLatencyUs,
		"max_read_latency_us":  s.maxReadLatencyUs.Load(),
		"max_write_latency_us": s.maxWriteLatencyUs.Load(),

		// Data quality metrics (CRITICAL FOR QUANT)
		"data_freshness_ms": freshnessMs,
		"cached_bytes":      s.bytesCached.Load(),

		// Reliability metrics (CRITICAL FOR QUANT)
		"read_errors":      s.readErrors.Load(),
		"write_errors":     s.writeErrors.Load(),
		"read_error_rate":  readErrorRate,
		"write_error_rate": writeErrorRate,
	}
}

// NewOptionCache creates a new option cache with L1 LRU
func NewOptionCache(redis *RedisClient, batcher *RedisBatcher) *OptionCache {
	// Create L1 LRU cache with eviction callback for metrics
	l1Cache, err := lru.NewWithEvict(
		L1CacheSize,
		func(key string, value *L1CacheEntry) {
			// Track evictions (happens when cache is full)
			// Note: We can't access OptionCache here, so we'll track in GetOption
		},
	)
	if err != nil {
		// Should never happen with valid size
		panic(fmt.Sprintf("Failed to create L1 cache: %v", err))
	}

	return &OptionCache{
		redis:   redis,
		batcher: batcher,
		l1Cache: l1Cache,
		// stats initializes with zero values automatically
		fieldMapPool: &sync.Pool{
			New: func() interface{} {
				return make(map[string]interface{}, 21)
			},
		},
	}
}

// StoreOption stores an option state in Redis (batched)
// Key pattern: option:{instrument_name}
// Index pattern: options:{underlying}:{type} (SET for fast lookups)
// Storage: ~75 bytes per option
// OPTIMIZATION #6: Track keys in SETs for O(1) lookup instead of O(n) KEYS scan
func (c *OptionCache) StoreOption(opt *types.OptionState) error {
	if c.batcher == nil {
		return fmt.Errorf("batcher not initialized")
	}

	key := fmt.Sprintf("option:%s", opt.InstrumentName)
	fields := fieldMapPool.Get().(map[string]interface{})

	// Clear existing fields
	for k := range fields {
		delete(fields, k)
	}
	// Build fields map (21 fields total)
	// NO metadata fields - those are parsed from instrument_name
	fields["mark_price"] = opt.MarkPrice
	fields["underlying_price"] = opt.UnderlyingPrice
	fields["mark_iv"] = opt.MarkIV
	fields["bid_price"] = opt.BidPrice
	fields["ask_price"] = opt.AskPrice
	fields["bid_iv"] = opt.BidIV
	fields["ask_iv"] = opt.AskIV
	fields["open_interest"] = opt.OpenInterest
	fields["delta"] = opt.Delta
	fields["gamma"] = opt.Gamma
	fields["vega"] = opt.Vega
	fields["theta"] = opt.Theta
	fields["rho"] = opt.Rho
	fields["theoretical_price"] = opt.TheoreticalPrice
	fields["price_deviation_pct"] = opt.PriceDeviationPct
	fields["price_deviation_abs"] = opt.PriceDeviationAbs
	fields["timestamp"] = opt.Timestamp.UnixMilli()
	fields["volume_usd"] = opt.VolumeUSD
	fields["bates_price"] = opt.BatesPrice
	fields["bates_price_diff"] = opt.BatesPriceDiff

	// Calculate TTL: 24 hours after expiration, with minimum of 24 hours
	// This prevents options from expiring too quickly in Redis
	ttl := time.Until(opt.ExpirationTime.Add(24 * time.Hour))
	const minTTL = 24 * time.Hour // Minimum 24 hours to keep options in cache
	if ttl < minTTL {
		ttl = minTTL
	}

	// Queue for batched write (non-blocking, ~0.5μs)
	// ✅ FIX: Batcher takes ownership, so we can't return to pool immediately
	// The map will be garbage collected after flush (acceptable overhead)
	start := time.Now()
	c.batcher.AddWithTTL(key, fields, ttl)
	latencyUs := uint64(time.Since(start).Microseconds())

	// Note: We don't return to pool here because batcher needs the map
	// This is acceptable since we're batching 1000 updates, so overhead is minimal

	// ====== INVALIDATE L1 CACHE ======
	// Accept 1-second staleness - next request will fetch fresh from Redis
	c.l1Mu.Lock()
	c.l1Cache.Remove(opt.InstrumentName)
	c.l1Mu.Unlock()

	// OPTIMIZATION: Batch index operations using HASH instead of SET
	// This allows batching (was 4 synchronous calls = 600μs!)
	// Using "idx:" prefix to avoid conflict with old SET-based keys
	if opt.Underlying != "" && opt.OptionType != "" {
		// Add to underlying-specific index: idx:BTC:call, idx:BTC:put, etc.
		indexKey := fmt.Sprintf("idx:%s:%s", opt.Underlying, opt.OptionType)
		indexFields := map[string]interface{}{
			opt.InstrumentName: 1, // Use HSET for batching
		}
		c.batcher.AddWithTTL(indexKey, indexFields, ttl)
	}

	if opt.Underlying != "" {
		// Add to "all options" index for underlying
		allKey := fmt.Sprintf("idx:%s", opt.Underlying)
		allFields := map[string]interface{}{
			opt.InstrumentName: 1, // Use HSET for batching
		}
		c.batcher.AddWithTTL(allKey, allFields, ttl)
	}

	c.stats.RecordWrite(uint64(len(fields)*50), latencyUs)

	return nil
}

// CleanupExpiredIndexes removes expired options from index HASHes
// Should be called periodically (e.g., every 5 minutes)
func (c *OptionCache) CleanupExpiredIndexes(ctx context.Context) error {
	if c.redis == nil {
		return nil
	}

	// Get all index keys
	indexKeys, err := c.redis.Keys(ctx, "idx:*")
	if err != nil {
		return fmt.Errorf("failed to get index keys: %w", err)
	}

	totalCleaned := 0
	for _, indexKey := range indexKeys {
		// Get all instruments in this index
		instruments, err := c.redis.GetClient().HKeys(ctx, indexKey).Result()
		if err != nil {
			continue
		}

		// Check which options still exist
		for _, instrument := range instruments {
			optionKey := fmt.Sprintf("option:%s", instrument)
			exists, err := c.redis.GetClient().Exists(ctx, optionKey).Result()
			if err != nil || exists == 0 {
				// Option expired or doesn't exist - remove from index
				c.redis.GetClient().HDel(ctx, indexKey, instrument)
				totalCleaned++
			}
		}
	}

	if totalCleaned > 0 {
		fmt.Printf("[OptionCache] Cleaned %d expired entries from indexes\n", totalCleaned)
	}

	return nil
}

// GetOption retrieves an option with three-tier lookup (L1 → Redis → miss)
// OPTIMIZATION: L1 cache provides 6x speedup for hot options
// Returns nil if not found (caller should fallback to TimescaleDB)
func (c *OptionCache) GetOption(ctx context.Context, instrumentName string) (*types.OptionState, error) {
	if c.redis == nil {
		c.stats.RecordRead(false, 0)
		c.stats.RecordReadError()
		return nil, fmt.Errorf("redis not initialized")
	}

	// ====== TIER 1: L1 Cache (5μs) ======
	c.l1Mu.RLock()
	entry, ok := c.l1Cache.Get(instrumentName)
	c.l1Mu.RUnlock()

	if ok && entry != nil {
		// Check if TTL expired
		if time.Since(entry.Timestamp) < entry.TTL {
			c.l1Hits.Add(1)
			c.stats.RecordRead(true, 5) // L1 hit is ~5μs
			return entry.Option, nil    // ✅ Cache hit (~5μs)
		}
		// TTL expired, remove stale entry
		c.l1Mu.Lock()
		c.l1Cache.Remove(instrumentName)
		c.l1Mu.Unlock()
	}

	// ====== TIER 2: Redis (30-400μs) ======
	c.l1Misses.Add(1)

	key := fmt.Sprintf("option:%s", instrumentName)

	// Fetch all fields from hash (~30μs)
	start := time.Now()
	fields, err := c.redis.HGetAll(ctx, key)
	latencyUs := uint64(time.Since(start).Microseconds())

	if err != nil {
		c.stats.RecordRead(false, latencyUs)
		c.stats.RecordReadError()
		return nil, fmt.Errorf("redis hgetall failed: %w", err)
	}

	if len(fields) == 0 {
		c.stats.RecordRead(false, latencyUs)
		return nil, nil // Not found
	}
	c.stats.RecordRead(true, latencyUs)
	// Parse metadata from instrument name (e.g., "BTC-25OCT25-106000-C")
	// This avoids storing redundant data in Redis
	opt, err := parseInstrumentToOptionState(instrumentName)
	if err != nil {
		return nil, fmt.Errorf("failed to parse instrument name: %w", err)
	}

	// Helper to parse float64
	parseFloat := func(s string) float64 {
		v, _ := strconv.ParseFloat(s, 64)
		return v
	}

	// Parse the 17 base stored fields from Redis
	if v, ok := fields["mark_price"]; ok {
		opt.MarkPrice = parseFloat(v)
	}
	if v, ok := fields["underlying_price"]; ok {
		opt.UnderlyingPrice = parseFloat(v)
	}
	if v, ok := fields["mark_iv"]; ok {
		opt.MarkIV = parseFloat(v)
	}
	if v, ok := fields["bid_price"]; ok {
		opt.BidPrice = parseFloat(v)
	}
	if v, ok := fields["ask_price"]; ok {
		opt.AskPrice = parseFloat(v)
	}
	if v, ok := fields["bid_iv"]; ok {
		opt.BidIV = parseFloat(v)
	}
	if v, ok := fields["ask_iv"]; ok {
		opt.AskIV = parseFloat(v)
	}
	if v, ok := fields["open_interest"]; ok {
		opt.OpenInterest = parseFloat(v)
	}
	if v, ok := fields["delta"]; ok {
		opt.Delta = parseFloat(v)
	}
	if v, ok := fields["gamma"]; ok {
		opt.Gamma = parseFloat(v)
	}
	if v, ok := fields["vega"]; ok {
		opt.Vega = parseFloat(v)
	}
	if v, ok := fields["theta"]; ok {
		opt.Theta = parseFloat(v)
	}
	if v, ok := fields["rho"]; ok {
		opt.Rho = parseFloat(v)
	}
	if v, ok := fields["theoretical_price"]; ok {
		opt.TheoreticalPrice = parseFloat(v)
	}
	if v, ok := fields["price_deviation_pct"]; ok {
		opt.PriceDeviationPct = parseFloat(v)
	}
	if v, ok := fields["price_deviation_abs"]; ok {
		opt.PriceDeviationAbs = parseFloat(v)
	}
	if v, ok := fields["timestamp"]; ok {
		ts, _ := strconv.ParseInt(v, 10, 64)
		opt.Timestamp = time.UnixMilli(ts)
	}

	if v, ok := fields["volume_usd"]; ok {
		opt.VolumeUSD = parseFloat(v)
	}

	// Parse Bates model fields
	if v, ok := fields["bates_price"]; ok {
		opt.BatesPrice = parseFloat(v)
	}
	if v, ok := fields["bates_price_diff"]; ok {
		opt.BatesPriceDiff = parseFloat(v)
	}

	// Calculate days to expiry from expiration time and timestamp
	if !opt.Timestamp.IsZero() && !opt.ExpirationTime.IsZero() {
		opt.DaysToExpiry = opt.ExpirationTime.Sub(opt.Timestamp).Hours() / 24.0
	}

	// Calculate mark_price_usd (not stored in Redis to save space)
	opt.MarkPriceUSD = opt.MarkPrice * opt.UnderlyingPrice

	// ====== POPULATE L1 CACHE ======
	c.l1Mu.Lock()
	c.l1Cache.Add(instrumentName, &L1CacheEntry{
		Option:    opt,
		Timestamp: time.Now(),
		TTL:       L1CacheTTL, // 1-second freshness guarantee
	})
	c.l1Mu.Unlock()

	return opt, nil
}

// GetOptions retrieves multiple options from Redis with filtering
// Returns empty slice if none found (caller should fallback to TimescaleDB)
// Parses metadata from instrument_name to avoid redundant storage
// OPTIMIZATION #6: Use SMEMBERS instead of KEYS for 10x faster lookups (O(1) vs O(n))
func (c *OptionCache) GetOptions(ctx context.Context, underlying string, optionType string) ([]*types.OptionState, error) {
	if c.redis == nil {
		return nil, fmt.Errorf("redis not initialized")
	}

	var instrumentNames []string
	var err error

	// OPTIMIZATION: Use HKEYS on batched HSET instead of SMEMBERS on SET
	// This allows index operations to be batched with main writes
	// Using "idx:" prefix for new HASH-based indexes
	if underlying != "" && optionType != "" {
		// Specific query: idx:BTC:call
		setKey := fmt.Sprintf("idx:%s:%s", underlying, optionType)
		instrumentNames, err = c.redis.GetClient().HKeys(ctx, setKey).Result()
	} else if underlying != "" {
		// All options for underlying: idx:BTC
		setKey := fmt.Sprintf("idx:%s", underlying)
		instrumentNames, err = c.redis.GetClient().HKeys(ctx, setKey).Result()
	} else {
		// Fallback to KEYS scan for "all options" query (rare)
		// TODO: Consider maintaining a global "options:all" SET
		keys, scanErr := c.redis.Keys(ctx, "option:*")
		if scanErr != nil {
			return nil, fmt.Errorf("redis keys scan failed: %w", scanErr)
		}
		// Extract instrument names from keys
		instrumentNames = make([]string, len(keys))
		for i, key := range keys {
			// Remove "option:" prefix
			if len(key) > 7 {
				instrumentNames[i] = key[7:]
			}
		}
	}

	if err != nil {
		return nil, fmt.Errorf("redis hkeys failed: %w", err)
	}

	if len(instrumentNames) == 0 {
		return []*types.OptionState{}, nil
	}

	// Build full keys for pipeline fetch
	keys := make([]string, len(instrumentNames))
	for i, name := range instrumentNames {
		keys[i] = fmt.Sprintf("option:%s", name)
	}

	// Fetch all options in parallel using pipeline
	pipe := c.redis.Pipeline()
	cmds := make(map[string]*redis.MapStringStringCmd, len(keys))

	for _, key := range keys {
		cmds[key] = pipe.HGetAll(ctx, key)
	}

	_, err = pipe.Exec(ctx)
	if err != nil && err != redis.Nil {
		return nil, fmt.Errorf("redis pipeline exec failed: %w", err)
	}

	// Parse results
	options := make([]*types.OptionState, 0, len(keys))

	parseFloat := func(s string) float64 {
		v, _ := strconv.ParseFloat(s, 64)
		return v
	}

	for key, cmd := range cmds {
		fields, err := cmd.Result()
		if err != nil || len(fields) == 0 {
			continue
		}

		// Extract instrument name from key (option:{instrument_name})
		instrumentName := ""
		if len(key) > 7 {
			instrumentName = key[7:]
		}

		// Parse metadata from instrument name
		opt, err := parseInstrumentToOptionState(instrumentName)
		if err != nil {
			continue // Skip invalid instrument names
		}

		// Apply option type filter (parsed from instrument name)
		if optionType != "" && opt.OptionType != optionType {
			continue
		}

		// Parse stored fields from Redis
		if v, ok := fields["mark_price"]; ok {
			opt.MarkPrice = parseFloat(v)
		}
		if v, ok := fields["underlying_price"]; ok {
			opt.UnderlyingPrice = parseFloat(v)
		}
		if v, ok := fields["mark_iv"]; ok {
			opt.MarkIV = parseFloat(v)
		}
		if v, ok := fields["bid_price"]; ok {
			opt.BidPrice = parseFloat(v)
		}
		if v, ok := fields["ask_price"]; ok {
			opt.AskPrice = parseFloat(v)
		}
		if v, ok := fields["bid_iv"]; ok {
			opt.BidIV = parseFloat(v)
		}
		if v, ok := fields["ask_iv"]; ok {
			opt.AskIV = parseFloat(v)
		}
		if v, ok := fields["open_interest"]; ok {
			opt.OpenInterest = parseFloat(v)
		}
		if v, ok := fields["delta"]; ok {
			opt.Delta = parseFloat(v)
		}
		if v, ok := fields["gamma"]; ok {
			opt.Gamma = parseFloat(v)
		}
		if v, ok := fields["vega"]; ok {
			opt.Vega = parseFloat(v)
		}
		if v, ok := fields["theta"]; ok {
			opt.Theta = parseFloat(v)
		}
		if v, ok := fields["rho"]; ok {
			opt.Rho = parseFloat(v)
		}
		if v, ok := fields["theoretical_price"]; ok {
			opt.TheoreticalPrice = parseFloat(v)
		}
		if v, ok := fields["price_deviation_pct"]; ok {
			opt.PriceDeviationPct = parseFloat(v)
		}
		if v, ok := fields["price_deviation_abs"]; ok {
			opt.PriceDeviationAbs = parseFloat(v)
		}
		if v, ok := fields["timestamp"]; ok {
			ts, _ := strconv.ParseInt(v, 10, 64)
			opt.Timestamp = time.UnixMilli(ts)
		}

		if v, ok := fields["volume_usd"]; ok {
			opt.VolumeUSD = parseFloat(v)
		}

		// Parse Bates model fields
		if v, ok := fields["bates_price"]; ok {
			opt.BatesPrice = parseFloat(v)
		}
		if v, ok := fields["bates_price_diff"]; ok {
			opt.BatesPriceDiff = parseFloat(v)
		}

		// Calculate days to expiry
		if !opt.Timestamp.IsZero() && !opt.ExpirationTime.IsZero() {
			opt.DaysToExpiry = opt.ExpirationTime.Sub(opt.Timestamp).Hours() / 24.0
		}

		// Calculate mark_price_usd (not stored in Redis to save space)
		opt.MarkPriceUSD = opt.MarkPrice * opt.UnderlyingPrice

		options = append(options, opt)
	}

	return options, nil
}

// DeleteOption removes an option from Redis
func (c *OptionCache) DeleteOption(ctx context.Context, instrumentName string) error {
	if c.redis == nil {
		return fmt.Errorf("redis not initialized")
	}

	key := fmt.Sprintf("option:%s", instrumentName)
	return c.redis.Delete(ctx, key)
}

// GetStats returns cache statistics
func (c *OptionCache) GetStats(ctx context.Context) (map[string]interface{}, error) {
	if c.redis == nil {
		return nil, fmt.Errorf("redis not initialized")
	}

	// ← REPLACE with lock-free metrics (no mutex!)
	metrics := c.stats.GetMetrics()
	metrics["key_pattern"] = "option:{instrument_name}"
	metrics["avg_size_bytes"] = 80

	// Add L1 cache metrics
	l1Hits := c.l1Hits.Load()
	l1Misses := c.l1Misses.Load()
	l1Total := l1Hits + l1Misses
	l1HitRate := float64(0)
	if l1Total > 0 {
		l1HitRate = float64(l1Hits) / float64(l1Total) * 100
	}

	c.l1Mu.RLock()
	l1Size := c.l1Cache.Len()
	c.l1Mu.RUnlock()

	metrics["l1_cache"] = map[string]interface{}{
		"hits":     l1Hits,
		"misses":   l1Misses,
		"hit_rate": fmt.Sprintf("%.1f%%", l1HitRate),
		"size":     l1Size,
		"capacity": L1CacheSize,
		"ttl_ms":   L1CacheTTL.Milliseconds(),
	}

	if c.batcher != nil {
		batcherStats := c.batcher.GetStats()
		metrics["batcher"] = batcherStats
	}

	return metrics, nil
}

// parseInstrumentToOptionState parses instrument name into OptionState with metadata
// Example: "BTC-25OCT25-106000-C" → {Underlying: "BTC", Strike: 106000, ...}
func parseInstrumentToOptionState(instrumentName string) (*types.OptionState, error) {
	// Use existing parser to get metadata
	parsed, err := parser.GetParsedInstrument(instrumentName)
	if err != nil {
		return nil, fmt.Errorf("failed to parse instrument: %w", err)
	}

	// Parse expiration time
	expirationTime, err := parseExpiration(parsed.Expiration)
	if err != nil {
		return nil, fmt.Errorf("failed to parse expiration: %w", err)
	}

	return &types.OptionState{
		InstrumentName: instrumentName,
		Underlying:     parsed.Underlying,
		Strike:         parsed.Strike,
		Expiration:     parsed.Expiration,
		ExpirationTime: expirationTime,
		OptionType:     parsed.OptionType,
	}, nil
}

// parseExpiration parses Deribit expiration format "4OCT25" to time.Time
func parseExpiration(expiration string) (time.Time, error) {
	// Deribit format: "4OCT25" = October 4, 2025 at 08:00 UTC
	layout := "2Jan06"
	t, err := time.Parse(layout, expiration)
	if err != nil {
		return time.Time{}, err
	}
	// Options expire at 08:00 UTC
	return time.Date(t.Year(), t.Month(), t.Day(), 8, 0, 0, 0, time.UTC), nil
}
