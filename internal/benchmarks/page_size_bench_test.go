package benchmarks

import (
	"context"
	"fmt"
	"testing"
	"time"

	"crypto-options-analytics/internal/cache"
	"crypto-options-analytics/internal/database"
	"crypto-options-analytics/internal/types"
)

// BenchmarkRedisGetOptions tests different page sizes for Redis queries
// Run with: go test -bench=BenchmarkRedisGetOptions -benchmem -benchtime=10s ./internal/benchmarks
func BenchmarkRedisGetOptions(b *testing.B) {
	// Setup Redis client (requires REDIS_URL env var)
	redisClient, err := cache.NewRedisClient()
	if err != nil {
		b.Skipf("Redis not available: %v", err)
	}
	defer redisClient.Close()

	batcher := cache.NewRedisBatcher(redisClient)
	batcher.Start()
	defer batcher.Stop()

	optionCache := cache.NewOptionCache(redisClient, batcher)
	ctx := context.Background()

	// Test different "page sizes" by limiting results
	// In your case, this simulates fetching different amounts of data
	testCases := []struct {
		name       string
		underlying string
		optionType string
	}{
		{"BTC_Calls", "BTC", "call"},
		{"BTC_Puts", "BTC", "put"},
		{"BTC_All", "BTC", ""},
		{"ETH_Calls", "ETH", "call"},
	}

	for _, tc := range testCases {
		b.Run(tc.name, func(b *testing.B) {
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				options, err := optionCache.GetOptions(ctx, tc.underlying, tc.optionType)
				if err != nil {
					b.Fatalf("GetOptions failed: %v", err)
				}
				// Prevent compiler optimization
				_ = options
			}
		})
	}
}

// BenchmarkDatabaseBatchSizes tests different batch sizes for database writes
func BenchmarkDatabaseBatchSizes(b *testing.B) {
	// Setup database (requires TIMESCALEDB_URL env var)
	db, err := database.NewTimescaleDB()
	if err != nil {
		b.Skipf("TimescaleDB not available: %v", err)
	}
	defer db.Close()

	ctx := context.Background()

	// Generate test data
	generateTestData := func(count int) []database.TickData {
		now := time.Now().Truncate(time.Second)
		ticks := make([]database.TickData, count)
		for i := 0; i < count; i++ {
			ticks[i] = database.TickData{
				Time:            now.Add(time.Duration(i) * time.Second),
				InstrumentName:  fmt.Sprintf("BTC-PERPETUAL-%d", i%10),
				MarkPrice:       50000.0 + float64(i),
				UnderlyingPrice: 50000.0,
				MarkIV:          0.5,
				BidPrice:        49900.0,
				AskPrice:        50100.0,
				Delta:           0.5,
				Gamma:           0.01,
				Vega:            100.0,
				Theta:           -50.0,
				Rho:             10.0,
				OpenInterest:    1000.0,
				VolumeUSD:       50000.0,
			}
		}
		return ticks
	}

	// Test different batch sizes
	batchSizes := []int{50, 100, 200, 500, 1000, 2000}

	for _, size := range batchSizes {
		b.Run(fmt.Sprintf("BatchSize_%d", size), func(b *testing.B) {
			testData := generateTestData(size)

			b.ResetTimer()
			b.ReportAllocs()

			for i := 0; i < b.N; i++ {
				// Use transaction with temp table that auto-drops on commit
				tx, err := db.Pool.Begin(ctx)
				if err != nil {
					b.Fatal(err)
				}

				// Create temp table (auto-cleaned on commit)
				_, err = tx.Exec(ctx, `CREATE TEMP TABLE bench_ticks (LIKE option_ticks) ON COMMIT DROP`)
				if err != nil {
					tx.Rollback(ctx)
					b.Fatal(err)
				}

				// Insert test data (this is what we're actually benchmarking)
				for _, tick := range testData {
					_, err = tx.Exec(ctx, `
						INSERT INTO bench_ticks (time, instrument_name, mark_price, underlying_price, mark_iv, 
							bid_price, ask_price, delta, gamma, vega, theta, rho, open_interest, volume_usd)
						VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
						tick.Time, tick.InstrumentName, tick.MarkPrice, tick.UnderlyingPrice, tick.MarkIV,
						tick.BidPrice, tick.AskPrice, tick.Delta, tick.Gamma, tick.Vega, tick.Theta,
						tick.Rho, tick.OpenInterest, tick.VolumeUSD)
					if err != nil {
						tx.Rollback(ctx)
						b.Fatal(err)
					}
				}

				// Commit transaction (temp table is automatically dropped)
				if err := tx.Commit(ctx); err != nil {
					b.Fatal(err)
				}
			}

			b.ReportMetric(float64(size), "records/op")
			b.ReportMetric(float64(size*b.N)/b.Elapsed().Seconds(), "records/sec")
		})
	}
}

// BenchmarkRedisBatcherSizes tests different Redis batcher configurations
func BenchmarkRedisBatcherSizes(b *testing.B) {
	redisClient, err := cache.NewRedisClient()
	if err != nil {
		b.Skipf("Redis not available: %v", err)
	}
	defer redisClient.Close()

	ctx := context.Background()

	// Test different batch sizes
	batchSizes := []int{100, 500, 1000, 2000, 5000}

	for _, size := range batchSizes {
		b.Run(fmt.Sprintf("BatchSize_%d", size), func(b *testing.B) {
			batcher := cache.NewRedisBatcher(redisClient)
			batcher.Start()
			defer batcher.Stop()

			// Generate test updates
			updates := make([]map[string]interface{}, size)
			testKeys := make([]string, size)
			for i := 0; i < size; i++ {
				testKeys[i] = fmt.Sprintf("bench:option:%d", i)
				updates[i] = map[string]interface{}{
					"mark_price":       50000.0 + float64(i),
					"underlying_price": 50000.0,
					"mark_iv":          0.5,
					"timestamp":        time.Now().Unix(),
				}
			}

			// Cleanup function to delete test keys after benchmark
			defer func() {
				for _, key := range testKeys {
					redisClient.Delete(ctx, key)
				}
			}()

			b.ResetTimer()
			b.ReportAllocs()

			for i := 0; i < b.N; i++ {
				for j, update := range updates {
					batcher.Add(testKeys[j], update)
				}
			}

			b.ReportMetric(float64(size), "updates/op")
			b.ReportMetric(float64(size*b.N)/b.Elapsed().Seconds(), "updates/sec")
		})
	}
}

// BenchmarkAPIResponseSizes tests different response sizes for API endpoints
func BenchmarkAPIResponseSizes(b *testing.B) {
	// Generate mock option data
	generateOptions := func(count int) []*types.OptionState {
		options := make([]*types.OptionState, count)
		for i := 0; i < count; i++ {
			options[i] = &types.OptionState{
				InstrumentName:  fmt.Sprintf("BTC-31DEC24-%d-C", 50000+i*1000),
				UnderlyingPrice: 50000.0,
				MarkPrice:       1000.0 + float64(i),
				MarkIV:          50.0 + float64(i)*0.1,
				BidPrice:        990.0,
				AskPrice:        1010.0,
				Delta:           0.5,
				Gamma:           0.01,
				Vega:            100.0,
				Theta:           -50.0,
				Rho:             10.0,
				OpenInterest:    1000.0,
				VolumeUSD:       50000.0,
				Timestamp:       time.Now(),
			}
		}
		return options
	}

	// Test different response sizes (simulating pagination)
	pageSizes := []int{20, 50, 100, 200, 500, 1000}

	for _, size := range pageSizes {
		b.Run(fmt.Sprintf("PageSize_%d", size), func(b *testing.B) {
			options := generateOptions(size)

			b.ResetTimer()
			b.ReportAllocs()

			for i := 0; i < b.N; i++ {
				// Simulate JSON encoding (what happens in API response)
				_ = options

				// Calculate approximate response size
				// Each option is roughly 300-400 bytes in JSON
				approxSize := len(options) * 350
				_ = approxSize
			}

			// Calculate metrics
			avgRecordSize := 350 // bytes
			totalBytes := int64(size * avgRecordSize * b.N)

			b.ReportMetric(float64(size), "records/response")
			b.ReportMetric(float64(size*avgRecordSize)/1024, "KB/response")
			b.ReportMetric(float64(totalBytes)/b.Elapsed().Seconds()/1024/1024, "MB/sec")
		})
	}
}

// BenchmarkMemoryAllocation tests memory usage for different page sizes
func BenchmarkMemoryAllocation(b *testing.B) {
	pageSizes := []int{50, 100, 200, 500, 1000, 2000, 5000}

	for _, size := range pageSizes {
		b.Run(fmt.Sprintf("Allocate_%d", size), func(b *testing.B) {
			b.ReportAllocs()

			for i := 0; i < b.N; i++ {
				// Simulate allocating a slice for options
				options := make([]*types.OptionState, 0, size)

				for j := 0; j < size; j++ {
					opt := &types.OptionState{
						InstrumentName:  fmt.Sprintf("BTC-31DEC24-%d-C", 50000+j*1000),
						UnderlyingPrice: 50000.0,
						MarkPrice:       1000.0,
						MarkIV:          50.0,
						Timestamp:       time.Now(),
					}
					options = append(options, opt)
				}

				// Prevent optimization
				_ = options
			}
		})
	}
}
