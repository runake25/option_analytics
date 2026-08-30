package cache

import (
	"context"
	"crypto-options-analytics/internal/logger"
	"fmt"
	"sync/atomic"
	"time"

	"github.com/sony/gobreaker"
	"go.uber.org/zap"
)

// CircuitBreakerRedisClient wraps RedisClient with circuit breaker pattern
// Embeds RedisClient so it can be used anywhere RedisClient is expected
type CircuitBreakerRedisClient struct {
	*RedisClient // Embedded for compatibility
	breaker      *gobreaker.CircuitBreaker
	failedOps    uint64 // Atomic counter for monitoring (use atomic.AddUint64)
}

// NewCircuitBreakerRedisClient creates a Redis client with circuit breaker
func NewCircuitBreakerRedisClient() (*CircuitBreakerRedisClient, error) {
	client, err := NewRedisClient()
	if err != nil {
		return nil, err
	}

	// Circuit breaker settings - tuned for fast failure detection
	settings := gobreaker.Settings{
		Name:        "RedisCircuitBreaker",
		MaxRequests: 3,                // Max requests in half-open state
		Interval:    5 * time.Second,  // Reset failure count after this interval
		Timeout:     10 * time.Second, // Faster recovery attempts
		ReadyToTrip: func(counts gobreaker.Counts) bool {
			// Open circuit after 3 consecutive failures OR 50% failure rate
			failureRatio := float64(counts.TotalFailures) / float64(counts.Requests)
			return counts.ConsecutiveFailures >= 3 || (counts.Requests >= 10 && failureRatio >= 0.5)
		},
		OnStateChange: func(name string, from gobreaker.State, to gobreaker.State) {
			// Only log state transitions (not every operation)
			logger.Log.Info("Redis circuit breaker state changed",
				zap.String("from", from.String()),
				zap.String("to", to.String()),
			)
		},
	}

	return &CircuitBreakerRedisClient{
		RedisClient: client,
		breaker:     gobreaker.NewCircuitBreaker(settings),
	}, nil
}

// Ping checks if Redis is reachable (with circuit breaker)
// Override the embedded method to add circuit breaker protection
func (cb *CircuitBreakerRedisClient) Ping(ctx context.Context) error {
	// Check context before executing
	select {
	case <-ctx.Done():
		return ctx.Err()
	default:
	}

	_, err := cb.breaker.Execute(func() (interface{}, error) {
		return nil, cb.RedisClient.Ping(ctx)
	})
	return err
}

// Set stores a value in Redis with circuit breaker protection
func (cb *CircuitBreakerRedisClient) Set(ctx context.Context, key string, value []byte, ttl time.Duration) error {
	// Check context before executing
	select {
	case <-ctx.Done():
		return ctx.Err()
	default:
	}

	_, err := cb.breaker.Execute(func() (interface{}, error) {
		return nil, cb.RedisClient.Set(ctx, key, value, ttl)
	})

	if err != nil {
		atomic.AddUint64(&cb.failedOps, 1) // Increment counter, no I/O
		return err
	}
	return nil
}

// Get retrieves a value from Redis with circuit breaker protection
func (cb *CircuitBreakerRedisClient) Get(ctx context.Context, key string) ([]byte, error) {
	// Check context before executing
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	default:
	}

	result, err := cb.breaker.Execute(func() (interface{}, error) {
		return cb.RedisClient.Get(ctx, key)
	})

	if err != nil {
		atomic.AddUint64(&cb.failedOps, 1)
		return nil, err
	}

	if result == nil {
		return nil, nil
	}

	// Safe type assertion
	data, ok := result.([]byte)
	if !ok {
		return nil, fmt.Errorf("unexpected type: %T", result)
	}
	return data, nil
}

// Delete removes a key from Redis with circuit breaker protection
func (cb *CircuitBreakerRedisClient) Delete(ctx context.Context, key string) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	default:
	}

	_, err := cb.breaker.Execute(func() (interface{}, error) {
		return nil, cb.RedisClient.Delete(ctx, key)
	})

	if err != nil {
		atomic.AddUint64(&cb.failedOps, 1)
		return err
	}
	return nil
}

// AddTimeSeriesPoint adds a metric with circuit breaker protection
func (cb *CircuitBreakerRedisClient) AddTimeSeriesPoint(ctx context.Context, key string, timestamp time.Time, value interface{}) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	default:
	}

	_, err := cb.breaker.Execute(func() (interface{}, error) {
		return nil, cb.RedisClient.AddTimeSeriesPoint(ctx, key, timestamp, value)
	})

	if err != nil {
		atomic.AddUint64(&cb.failedOps, 1)
		return err
	}
	return nil
}

// GetTimeSeriesRange retrieves time-series data with circuit breaker protection
func (cb *CircuitBreakerRedisClient) GetTimeSeriesRange(ctx context.Context, key string, start, end time.Time) ([]string, error) {
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	default:
	}

	result, err := cb.breaker.Execute(func() (interface{}, error) {
		return cb.RedisClient.GetTimeSeriesRange(ctx, key, start, end)
	})

	if err != nil {
		atomic.AddUint64(&cb.failedOps, 1)
		return nil, err // Return error explicitly, don't hide it
	}

	// Safe type assertion
	data, ok := result.([]string)
	if !ok {
		return nil, fmt.Errorf("unexpected type: %T", result)
	}
	return data, nil
}

// RemoveOldTimeSeriesData removes old data with circuit breaker protection
func (cb *CircuitBreakerRedisClient) RemoveOldTimeSeriesData(ctx context.Context, key string, before time.Time) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	default:
	}

	_, err := cb.breaker.Execute(func() (interface{}, error) {
		return nil, cb.RedisClient.RemoveOldTimeSeriesData(ctx, key, before)
	})

	if err != nil {
		atomic.AddUint64(&cb.failedOps, 1)
		return err
	}
	return nil
}

// State returns the current circuit breaker state
func (cb *CircuitBreakerRedisClient) State() gobreaker.State {
	return cb.breaker.State()
}

// StateString returns a human-readable circuit breaker state
func (cb *CircuitBreakerRedisClient) StateString() string {
	state := cb.breaker.State()
	switch state {
	case gobreaker.StateClosed:
		return "CLOSED (healthy)"
	case gobreaker.StateHalfOpen:
		return "HALF-OPEN (testing)"
	case gobreaker.StateOpen:
		return "OPEN (failing)"
	default:
		return fmt.Sprintf("UNKNOWN (%v)", state)
	}
}

// GetFailedOps returns the count of failed operations (for monitoring)
func (cb *CircuitBreakerRedisClient) GetFailedOps() uint64 {
	return atomic.LoadUint64(&cb.failedOps)
}
