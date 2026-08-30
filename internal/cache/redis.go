package cache

import (
	"context"
	"crypto-options-analytics/internal/logger"
	"fmt"
	"net"
	"os"
	"time"

	"github.com/bytedance/sonic"
	"github.com/redis/go-redis/v9"
	"go.uber.org/zap"
)

// RedisClient wraps the Redis client with helper methods
type RedisClient struct {
	client *redis.Client
}

// NewRedisClient creates a new Redis client with optimized connection pool
// OPTIMIZATION: High-performance pool configuration for sub-100μs writes
func NewRedisClient() (*RedisClient, error) {
	// Get Redis URL from environment (default: localhost:6379)
	redisURL := os.Getenv("REDIS_URL")
	if redisURL == "" {
		redisURL = "localhost:6379"
	}

	// Create Redis client with high-performance configuration
	client := redis.NewClient(&redis.Options{
		Addr: redisURL,

		// OPTIMIZATION #1: Connection Pool (Critical for Performance)
		// Target: 629μs → 80μs (7-8x faster)
		PoolSize:     100,                    // Max connections (default: 10*CPU cores ~40)
		MinIdleConns: 20,                     // Pre-warmed idle connections (default: 0)
		PoolTimeout:  500 * time.Millisecond, // Wait time for pool (default: 4s)

		// OPTIMIZATION #2: Aggressive Timeouts for Localhost
		// Reduces latency for local Redis instances
		DialTimeout:  1 * time.Second,        // Connection timeout
		ReadTimeout:  500 * time.Millisecond, // Read timeout (default: 3s)
		WriteTimeout: 500 * time.Millisecond, // Write timeout (default: 3s)

		// Retry Configuration
		MaxRetries:      2,                     // Retry failed commands (default: 3)
		MinRetryBackoff: 8 * time.Millisecond,  // Min backoff between retries
		MaxRetryBackoff: 50 * time.Millisecond, // Max backoff between retries

		// Connection Lifecycle
		ConnMaxIdleTime: 5 * time.Minute,  // Close idle connections after 5min
		ConnMaxLifetime: 30 * time.Minute, // Recycle connections every 30min

		// Performance
		MaxActiveConns: 200, // Reasonable upper bound (2x pool size)

		// OPTIMIZATION #3: Custom Dialer with TCP_NODELAY
		// Disables Nagle's algorithm for immediate packet sending
		// Saves 40-200μs per write (critical for sub-ms latency)
		Dialer: func(ctx context.Context, network, addr string) (net.Conn, error) {
			dialer := &net.Dialer{
				Timeout:   500 * time.Millisecond,
				KeepAlive: 30 * time.Second,
			}
			conn, err := dialer.DialContext(ctx, network, addr)
			if err != nil {
				return nil, err
			}

			// Disable Nagle's algorithm (send packets immediately)
			if tcpConn, ok := conn.(*net.TCPConn); ok {
				tcpConn.SetNoDelay(true) // ← KEY OPTIMIZATION for low latency
				tcpConn.SetKeepAlive(true)
				tcpConn.SetKeepAlivePeriod(30 * time.Second)
			}

			return conn, nil
		},
	})

	// Test connection with ping
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	if err := client.Ping(ctx).Err(); err != nil {
		return nil, fmt.Errorf("failed to connect to Redis at %s: %w", redisURL, err)
	}

	// Log pool configuration
	logger.Info("Connected to Redis with optimized pool",
		zap.String("address", redisURL),
		zap.Int("pool_size", 100),
		zap.Int("min_idle_conns", 20),
		zap.Duration("read_timeout", 100*time.Millisecond),
		zap.Duration("write_timeout", 100*time.Millisecond),
		zap.Bool("tcp_nodelay", true),
	)

	return &RedisClient{
		client: client,
	}, nil
}

// Close closes the Redis connection
func (r *RedisClient) Close() error {
	return r.client.Close()
}

// Ping checks if Redis is reachable
func (r *RedisClient) Ping(ctx context.Context) error {
	return r.client.Ping(ctx).Err()
}

// GetClient returns the underlying Redis client for direct access
func (r *RedisClient) GetClient() *redis.Client {
	return r.client
}

// Set stores a value in Redis with TTL
func (r *RedisClient) Set(ctx context.Context, key string, value []byte, ttl time.Duration) error {
	return r.client.Set(ctx, key, value, ttl).Err()
}

// Get retrieves a value from Redis
func (r *RedisClient) Get(ctx context.Context, key string) ([]byte, error) {
	val, err := r.client.Get(ctx, key).Result()
	if err == redis.Nil {
		return nil, nil // Key doesn't exist
	}
	if err != nil {
		return nil, err
	}
	return []byte(val), nil
}

// Delete removes a key from Redis
func (r *RedisClient) Delete(ctx context.Context, key string) error {
	return r.client.Del(ctx, key).Err()
}

// AddTimeSeriesPoint adds a metric data point to a Redis Sorted Set
// Score is the Unix timestamp (milliseconds), member is the JSON-encoded metric value
func (r *RedisClient) AddTimeSeriesPoint(ctx context.Context, key string, timestamp time.Time, value interface{}) error {
	// Marshal value to JSON using sonic
	jsonData, err := sonic.Marshal(value)
	if err != nil {
		return fmt.Errorf("failed to marshal value to JSON: %w", err)
	}

	score := float64(timestamp.UnixMilli())
	return r.client.ZAdd(ctx, key, redis.Z{
		Score:  score,
		Member: string(jsonData),
	}).Err()
}

// GetTimeSeriesRange retrieves time-series data points within a time range
// Returns data points sorted by timestamp (oldest first)
func (r *RedisClient) GetTimeSeriesRange(ctx context.Context, key string, start, end time.Time) ([]string, error) {
	startScore := start.UnixMilli()
	endScore := end.UnixMilli()

	vals, err := r.client.ZRangeByScore(ctx, key, &redis.ZRangeBy{
		Min: fmt.Sprintf("%d", startScore),
		Max: fmt.Sprintf("%d", endScore),
	}).Result()

	return vals, err
}

// RemoveOldTimeSeriesData removes data points older than the specified time
func (r *RedisClient) RemoveOldTimeSeriesData(ctx context.Context, key string, before time.Time) error {
	score := before.UnixMilli()
	return r.client.ZRemRangeByScore(ctx, key, "-inf", fmt.Sprintf("%d", score)).Err()
}

// Pipeline creates a Redis pipeline for batch operations
func (r *RedisClient) Pipeline() redis.Pipeliner {
	return r.client.Pipeline()
}

// Context returns the context for Redis operations
func (r *RedisClient) Context() context.Context {
	return context.Background()
}

// HSet sets hash fields
func (r *RedisClient) HSet(ctx context.Context, key string, values ...interface{}) error {
	return r.client.HSet(ctx, key, values...).Err()
}

// HGetAll retrieves all fields from a hash
func (r *RedisClient) HGetAll(ctx context.Context, key string) (map[string]string, error) {
	return r.client.HGetAll(ctx, key).Result()
}

// HMGet retrieves multiple hash fields
func (r *RedisClient) HMGet(ctx context.Context, key string, fields ...string) ([]interface{}, error) {
	return r.client.HMGet(ctx, key, fields...).Result()
}

// Scan iterates over keys matching a pattern using cursor-based iteration
// This is non-blocking and safe for production use
func (r *RedisClient) Scan(ctx context.Context, cursor uint64, match string, count int64) ([]string, uint64, error) {
	keys, cursor, err := r.client.Scan(ctx, cursor, match, count).Result()
	return keys, cursor, err
}

// Expire sets a TTL on a key
func (r *RedisClient) Expire(ctx context.Context, key string, ttl time.Duration) error {
	return r.client.Expire(ctx, key, ttl).Err()
}

// Keys returns all keys matching a pattern
// WARNING: This is a blocking operation - use Scan for production
func (r *RedisClient) Keys(ctx context.Context, pattern string) ([]string, error) {
	return r.client.Keys(ctx, pattern).Result()
}
