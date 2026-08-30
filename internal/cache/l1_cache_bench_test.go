package cache

import (
	"context"
	"testing"
	"time"

	"crypto-options-analytics/internal/types"

	lru "github.com/hashicorp/golang-lru/v2"
)

// BenchmarkL1CacheHit measures L1 cache hit performance
func BenchmarkL1CacheHit(b *testing.B) {
	cache := &OptionCache{}
	l1Cache, _ := lru.New[string, *L1CacheEntry](L1CacheSize)
	cache.l1Cache = l1Cache

	instrumentName := "BTC-25OCT25-106000-C"
	opt := &types.OptionState{
		InstrumentName:  instrumentName,
		Underlying:      "BTC",
		Strike:          106000,
		MarkPrice:       0.0123,
		UnderlyingPrice: 100000,
	}

	// Populate L1 cache
	cache.l1Mu.Lock()
	cache.l1Cache.Add(instrumentName, &L1CacheEntry{
		Option:    opt,
		Timestamp: time.Now(),
		TTL:       L1CacheTTL,
	})
	cache.l1Mu.Unlock()

	ctx := context.Background()

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_, _ = cache.GetOption(ctx, instrumentName)
	}
}

// BenchmarkL1CacheHitParallel measures L1 cache hit performance under concurrency
func BenchmarkL1CacheHitParallel(b *testing.B) {
	cache := &OptionCache{}
	l1Cache, _ := lru.New[string, *L1CacheEntry](L1CacheSize)
	cache.l1Cache = l1Cache

	instrumentName := "BTC-25OCT25-106000-C"
	opt := &types.OptionState{
		InstrumentName:  instrumentName,
		Underlying:      "BTC",
		Strike:          106000,
		MarkPrice:       0.0123,
		UnderlyingPrice: 100000,
	}

	// Populate L1 cache
	cache.l1Mu.Lock()
	cache.l1Cache.Add(instrumentName, &L1CacheEntry{
		Option:    opt,
		Timestamp: time.Now(),
		TTL:       L1CacheTTL,
	})
	cache.l1Mu.Unlock()

	ctx := context.Background()

	b.ResetTimer()
	b.RunParallel(func(pb *testing.PB) {
		for pb.Next() {
			_, _ = cache.GetOption(ctx, instrumentName)
		}
	})
}

// BenchmarkL1CacheMultipleInstruments measures performance with multiple instruments
func BenchmarkL1CacheMultipleInstruments(b *testing.B) {
	cache := &OptionCache{}
	l1Cache, _ := lru.New[string, *L1CacheEntry](L1CacheSize)
	cache.l1Cache = l1Cache

	// Populate L1 cache with 100 instruments
	instruments := make([]string, 100)
	for i := 0; i < 100; i++ {
		instrumentName := "BTC-25OCT25-106000-C"
		instruments[i] = instrumentName

		opt := &types.OptionState{
			InstrumentName:  instrumentName,
			Underlying:      "BTC",
			Strike:          float64(106000 + i*1000),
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
	}

	ctx := context.Background()

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		// Rotate through instruments
		instrumentName := instruments[i%len(instruments)]
		_, _ = cache.GetOption(ctx, instrumentName)
	}
}

// BenchmarkL1CacheInvalidation measures invalidation performance
func BenchmarkL1CacheInvalidation(b *testing.B) {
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

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		// Populate cache
		cache.l1Mu.Lock()
		cache.l1Cache.Add(opt.InstrumentName, &L1CacheEntry{
			Option:    opt,
			Timestamp: time.Now(),
			TTL:       L1CacheTTL,
		})
		cache.l1Mu.Unlock()

		// Invalidate
		_ = cache.StoreOption(opt)
	}
}

// BenchmarkL1vsRedis compares L1 cache vs Redis lookup
// Note: This requires Redis to be running
func BenchmarkL1vsRedis(b *testing.B) {
	cache := &OptionCache{}
	l1Cache, _ := lru.New[string, *L1CacheEntry](L1CacheSize)
	cache.l1Cache = l1Cache

	instrumentName := "BTC-25OCT25-106000-C"
	opt := &types.OptionState{
		InstrumentName:  instrumentName,
		Underlying:      "BTC",
		Strike:          106000,
		MarkPrice:       0.0123,
		UnderlyingPrice: 100000,
	}

	ctx := context.Background()

	b.Run("L1Hit", func(b *testing.B) {
		// Populate L1 cache
		cache.l1Mu.Lock()
		cache.l1Cache.Add(instrumentName, &L1CacheEntry{
			Option:    opt,
			Timestamp: time.Now(),
			TTL:       L1CacheTTL,
		})
		cache.l1Mu.Unlock()

		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			_, _ = cache.GetOption(ctx, instrumentName)
		}
	})

	b.Run("L1Miss_RedisFallback", func(b *testing.B) {
		// Clear L1 cache to force Redis lookups
		cache.l1Mu.Lock()
		cache.l1Cache.Purge()
		cache.l1Mu.Unlock()

		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			_, _ = cache.GetOption(ctx, instrumentName)
			// Clear L1 after each lookup to force Redis hit
			cache.l1Mu.Lock()
			cache.l1Cache.Remove(instrumentName)
			cache.l1Mu.Unlock()
		}
	})
}
