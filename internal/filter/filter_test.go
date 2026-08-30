// File: internal/filter/filter_test.go
// Tests for production-grade filtering

package filter

import (
	"context"
	"crypto-options-analytics/internal/cache"
	"sync"
	"testing"
	"time"
)

// Shared test infrastructure
var (
	testCache     *cache.OptionCache
	testCacheOnce sync.Once
	testCacheErr  error
)

func getTestCache() (*cache.OptionCache, error) {
	testCacheOnce.Do(func() {
		redisClient, err := cache.NewRedisClient()
		if err != nil {
			testCacheErr = err
			return
		}

		batcher := cache.NewRedisBatcher(redisClient)
		batcher.Start()

		testCache = cache.NewOptionCache(redisClient, batcher)
	})

	return testCache, testCacheErr
}

func TestFilterRealData(t *testing.T) {
	if testing.Short() {
		t.Skip("Skipping integration test")
	}

	t.Setenv("INTEGRATION_TEST_RUN", time.Now().String())

	optionCache, err := getTestCache()
	if err != nil {
		t.Fatalf("Failed to get cache: %v", err)
	}

	ctx := context.Background()
	options, err := optionCache.GetOptions(ctx, "BTC", "")
	if err != nil {
		t.Fatalf("Failed to fetch options: %v", err)
	}

	if len(options) == 0 {
		t.Fatal("No options in cache")
	}

	t.Logf("Testing filter on %d BTC options", len(options))

	criteria := DefaultFilterCriteria()
	filtered, stats := Filter(options, criteria)

	t.Logf("\n=== Filter Results ===")
	t.Logf("Total: %d", stats.Total)
	t.Logf("Passed: %d (%.1f%%)", stats.Passed, stats.PassRate*100)
	t.Logf("Failed: %d", stats.Failed)

	if stats.UsedFallback {
		t.Logf("Fallback: YES (added %d)", stats.FallbackCount)
	}

	if len(stats.StageFailures) > 0 {
		t.Logf("\nFailures by stage:")
		for stage, count := range stats.StageFailures {
			t.Logf("  %s: %d", stage, count)
		}
	}

	if len(filtered) == 0 {
		t.Error("Filter passed 0 options")
	}
}
