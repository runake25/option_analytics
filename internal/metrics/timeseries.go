package metrics

import (
	"context"
	"fmt"
	"time"

	"crypto-options-analytics/internal/cache"
	"crypto-options-analytics/internal/logger"

	"github.com/bytedance/sonic"
	"go.uber.org/zap"
)

const (
	// Time-series retention period (3 minutes to match frontend PerformanceDashboard)
	// Frontend expects 60 points × 3s = 180s of historical data
	TimeSeriesRetention = 180 * time.Second

	// Redis key prefixes for time-series data
	RedisMetricsKey = "metrics:redis:timeseries"
)

// TimeSeriesPoint represents a single metric data point with timestamp
type TimeSeriesPoint struct {
	Timestamp time.Time   `json:"timestamp"`
	Value     interface{} `json:"value"`
}

// RedisMetricsPoint represents Redis cache metrics at a point in time
type RedisMetricsPoint struct {
	Timestamp time.Time `json:"timestamp"`
	HitRate   float64   `json:"hit_rate"`
	MissRate  float64   `json:"miss_rate"`
	Hits      uint64    `json:"hits"`
	Misses    uint64    `json:"misses"`
}

// TimeSeriesStorage handles storing and retrieving time-series metrics
type TimeSeriesStorage struct {
	redisClient *cache.RedisClient
}

// NewTimeSeriesStorage creates a new time-series storage
func NewTimeSeriesStorage(redisClient *cache.RedisClient) *TimeSeriesStorage {
	return &TimeSeriesStorage{
		redisClient: redisClient,
	}
}

// StoreRedisMetrics stores Redis cache metrics as a time-series point
func (ts *TimeSeriesStorage) StoreRedisMetrics(ctx context.Context, hitRate, missRate float64, hits, misses uint64) error {
	now := time.Now()
	point := RedisMetricsPoint{
		Timestamp: now,
		HitRate:   hitRate,
		MissRate:  missRate,
		Hits:      hits,
		Misses:    misses,
	}

	// Store in Redis Sorted Set (AddTimeSeriesPoint will use sonic internally)
	return ts.redisClient.AddTimeSeriesPoint(ctx, RedisMetricsKey, now, point)
}

// GetRedisMetricsTimeSeries retrieves Redis metrics for the last N seconds
func (ts *TimeSeriesStorage) GetRedisMetricsTimeSeries(ctx context.Context, duration time.Duration) ([]RedisMetricsPoint, error) {
	now := time.Now()
	start := now.Add(-duration)

	// Get data from Redis
	vals, err := ts.redisClient.GetTimeSeriesRange(ctx, RedisMetricsKey, start, now)
	if err != nil {
		return nil, fmt.Errorf("failed to get Redis metrics time-series: %w", err)
	}

	// Parse JSON data points
	points := make([]RedisMetricsPoint, 0, len(vals))
	for _, val := range vals {
		var point RedisMetricsPoint
		if err := sonic.Unmarshal([]byte(val), &point); err != nil {
			// Skip invalid data points
			continue
		}
		points = append(points, point)
	}

	return points, nil
}

// CleanupOldData removes data points older than the retention period
func (ts *TimeSeriesStorage) CleanupOldData(ctx context.Context) error {
	cutoff := time.Now().Add(-TimeSeriesRetention)

	// Clean up Redis metrics
	if err := ts.redisClient.RemoveOldTimeSeriesData(ctx, RedisMetricsKey, cutoff); err != nil {
		return fmt.Errorf("failed to cleanup old Redis metrics: %w", err)
	}

	return nil
}

// StartCleanupJob starts a background goroutine that periodically cleans up old data
func (ts *TimeSeriesStorage) StartCleanupJob(ctx context.Context, interval time.Duration) {
	ticker := time.NewTicker(interval)
	go func() {
		defer ticker.Stop()
		consecutiveErrors := 0
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if err := ts.CleanupOldData(ctx); err != nil {
					consecutiveErrors++
					// OPTIMIZATION: Only log every 10th error to avoid spam when Redis is down
					if consecutiveErrors%10 == 1 {
						logger.Error("Failed to cleanup old metrics data",
							zap.Error(err),
							zap.Int("consecutive_errors", consecutiveErrors))
					}
				} else {
					consecutiveErrors = 0 // Reset on success
				}
			}
		}
	}()
}
