package cache

import (
	"context"
	"testing"
	"time"

	"crypto-options-analytics/internal/types"

	lru "github.com/hashicorp/golang-lru/v2"
	"github.com/stretchr/testify/require"
)

func TestL1CacheHit(t *testing.T) {
	// Create cache
	cache := &OptionCache{}
	l1Cache, _ := lru.New[string, *L1CacheEntry](L1CacheSize)
	cache.l1Cache = l1Cache

	instrumentName := "BTC-25OCT25-106000-C"

	// Manually populate L1 cache
	opt := &types.OptionState{
		InstrumentName:  instrumentName,
		Underlying:      "BTC",
		Strike:          106000,
		MarkPrice:       0.0123,
		UnderlyingPrice: 100000,
	}

	cache.l1Mu.Lock()
	cache.l1Cache.Add(instrumentName, &L1CacheEntry{
		Option:    opt,
		Timestamp: time.Now(),
		TTL:       L1CacheTTL,
	})
	cache.l1Mu.Unlock()

	// Test L1 cache lookup directly
	cache.l1Mu.RLock()
	entry, exists := cache.l1Cache.Get(instrumentName)
	cache.l1Mu.RUnlock()

	require.True(t, exists)
	require.NotNil(t, entry)
	require.Equal(t, instrumentName, entry.Option.InstrumentName)
	require.True(t, time.Since(entry.Timestamp) < entry.TTL) // Not expired
}

func TestL1CacheExpiration(t *testing.T) {
	cache := &OptionCache{}
	l1Cache, _ := lru.New[string, *L1CacheEntry](L1CacheSize)
	cache.l1Cache = l1Cache

	instrumentName := "BTC-25OCT25-106000-C"

	// Populate L1 cache with expired entry
	opt := &types.OptionState{
		InstrumentName: instrumentName,
		Underlying:     "BTC",
		Strike:         106000,
	}

	cache.l1Mu.Lock()
	cache.l1Cache.Add(instrumentName, &L1CacheEntry{
		Option:    opt,
		Timestamp: time.Now().Add(-2 * time.Second), // Expired (TTL is 1 second)
		TTL:       L1CacheTTL,
	})
	cache.l1Mu.Unlock()

	// Verify entry was added
	cache.l1Mu.RLock()
	size := cache.l1Cache.Len()
	cache.l1Mu.RUnlock()
	require.Equal(t, 1, size)

	// Next call should detect expiration and remove entry
	// Note: This will fail to fetch from Redis in test, but that's OK
	// We're just testing TTL expiration logic
	_, _ = cache.GetOption(context.Background(), instrumentName)

	// Verify expired entry was removed
	cache.l1Mu.RLock()
	size = cache.l1Cache.Len()
	cache.l1Mu.RUnlock()
	require.Equal(t, 0, size)

	// Verify L1 miss was recorded
	require.Equal(t, uint64(1), cache.l1Misses.Load())
}

func TestL1CacheInvalidation(t *testing.T) {
	cache := &OptionCache{}
	l1Cache, _ := lru.New[string, *L1CacheEntry](L1CacheSize)
	cache.l1Cache = l1Cache
	cache.batcher = &RedisBatcher{} // Mock batcher

	opt := &types.OptionState{
		InstrumentName:  "BTC-25OCT25-106000-C",
		Underlying:      "BTC",
		Strike:          106000,
		MarkPrice:       0.0123,
		UnderlyingPrice: 100000,
		ExpirationTime:  time.Now().Add(30 * 24 * time.Hour),
	}

	// Populate L1 cache
	cache.l1Mu.Lock()
	cache.l1Cache.Add(opt.InstrumentName, &L1CacheEntry{
		Option:    opt,
		Timestamp: time.Now(),
		TTL:       L1CacheTTL,
	})
	cache.l1Mu.Unlock()

	// Verify entry exists
	cache.l1Mu.RLock()
	_, exists := cache.l1Cache.Get(opt.InstrumentName)
	cache.l1Mu.RUnlock()
	require.True(t, exists)

	// Store option (should invalidate L1 cache)
	err := cache.StoreOption(opt)
	require.NoError(t, err)

	// Verify entry was removed
	cache.l1Mu.RLock()
	_, exists = cache.l1Cache.Get(opt.InstrumentName)
	cache.l1Mu.RUnlock()
	require.False(t, exists)
}

func TestL1CacheMetrics(t *testing.T) {
	cache := &OptionCache{}
	l1Cache, _ := lru.New[string, *L1CacheEntry](L1CacheSize)
	cache.l1Cache = l1Cache
	redis, _ := NewRedisClient()
	cache.redis = redis

	// Simulate some hits and misses
	cache.l1Hits.Store(80)
	cache.l1Misses.Store(20)

	// Populate cache with some entries
	for i := 0; i < 10; i++ {
		opt := &types.OptionState{
			InstrumentName: "BTC-25OCT25-106000-C",
		}
		cache.l1Mu.Lock()
		cache.l1Cache.Add(opt.InstrumentName, &L1CacheEntry{
			Option:    opt,
			Timestamp: time.Now(),
			TTL:       L1CacheTTL,
		})
		cache.l1Mu.Unlock()
	}

	// Get metrics
	metrics, err := cache.GetStats(context.Background())
	require.NoError(t, err)

	l1Metrics, ok := metrics["l1_cache"].(map[string]interface{})
	require.True(t, ok)

	require.Equal(t, uint64(80), l1Metrics["hits"])
	require.Equal(t, uint64(20), l1Metrics["misses"])
	require.Equal(t, "80.0%", l1Metrics["hit_rate"])
	require.Equal(t, 1, l1Metrics["size"]) // Only 1 unique instrument added
	require.Equal(t, L1CacheSize, l1Metrics["capacity"])
}

func TestL1CacheConcurrency(t *testing.T) {
	cache := &OptionCache{}
	l1Cache, _ := lru.New[string, *L1CacheEntry](L1CacheSize)
	cache.l1Cache = l1Cache

	instrumentName := "BTC-25OCT25-106000-C"
	opt := &types.OptionState{
		InstrumentName: instrumentName,
		Underlying:     "BTC",
		Strike:         106000,
	}

	// Populate L1 cache
	cache.l1Mu.Lock()
	cache.l1Cache.Add(instrumentName, &L1CacheEntry{
		Option:    opt,
		Timestamp: time.Now(),
		TTL:       L1CacheTTL,
	})
	cache.l1Mu.Unlock()

	// Simulate concurrent reads (100 goroutines, 1000 reads each)
	const numGoroutines = 100
	const readsPerGoroutine = 1000

	done := make(chan bool, numGoroutines)

	for i := 0; i < numGoroutines; i++ {
		go func() {
			for j := 0; j < readsPerGoroutine; j++ {
				_, _ = cache.GetOption(context.Background(), instrumentName)
			}
			done <- true
		}()
	}

	// Wait for all goroutines
	for i := 0; i < numGoroutines; i++ {
		<-done
	}

	// Verify no panics occurred and hits were recorded
	hits := cache.l1Hits.Load()
	require.Greater(t, hits, uint64(0))
}
