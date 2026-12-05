package database

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// ErrNotConfigured marks a connection failure that waiting cannot fix: the URL is unset or malformed.
var ErrNotConfigured = errors.New("timescaledb not configured")

// TimescaleDB manages the connection pool to TimescaleDB
type TimescaleDB struct {
	Pool *pgxpool.Pool
}

// NewTimescaleDB creates a new TimescaleDB connection pool
func NewTimescaleDB() (*TimescaleDB, error) {
	// Get database URL from environment
	dbURL := os.Getenv("TIMESCALEDB_URL")
	if dbURL == "" {
		return nil, fmt.Errorf("%w: TIMESCALEDB_URL environment variable not set", ErrNotConfigured)
	}

	// Parse connection config
	config, err := pgxpool.ParseConfig(dbURL)
	if err != nil {
		return nil, fmt.Errorf("%w: failed to parse database URL: %v", ErrNotConfigured, err)
	}

	// Configure connection pool
	config.MaxConns = 25                                // Maximum connections
	config.MinConns = 5                                 // Minimum idle connections
	config.MaxConnLifetime = time.Hour                  // Recycle connections after 1 hour
	config.MaxConnIdleTime = 30 * time.Minute           // Close idle connections after 30 min
	config.HealthCheckPeriod = time.Minute              // Health check every minute
	config.ConnConfig.ConnectTimeout = 30 * time.Second // Connection timeout

	// Create connection pool
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return nil, fmt.Errorf("failed to create connection pool: %w", err)
	}

	// Test connection
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("failed to ping database: %w", err)
	}

	log.Printf("[TimescaleDB] Connected successfully (max_conns=%d, min_conns=%d)\n",
		config.MaxConns, config.MinConns)

	db := &TimescaleDB{Pool: pool}

	// Log initial pool stats
	db.LogPoolStats()

	return db, nil
}

// ConnectWithRetry connects like NewTimescaleDB but keeps trying with exponential backoff (1 s, doubling,
// capped at 10 s) for up to maxWait. The container healthcheck can pass while Postgres is still running its
// first-boot init scripts on a unix socket with TCP closed, so one failed attempt at backend start does not
// mean the database is absent. A missing or malformed URL is returned at once.
func ConnectWithRetry(ctx context.Context, maxWait time.Duration) (*TimescaleDB, error) {
	return retryConnect(ctx, maxWait, time.Second, NewTimescaleDB)
}

func retryConnect(ctx context.Context, maxWait, firstDelay time.Duration, connect func() (*TimescaleDB, error)) (*TimescaleDB, error) {
	deadline := time.Now().Add(maxWait)
	delay := firstDelay
	for {
		db, err := connect()
		if err == nil {
			return db, nil
		}
		if errors.Is(err, ErrNotConfigured) {
			return nil, err
		}
		wait := delay
		if remaining := time.Until(deadline); remaining < wait {
			wait = remaining
		}
		if wait <= 0 {
			return nil, err
		}
		log.Printf("[TimescaleDB] connect failed, retrying in %v: %v", wait, err)
		select {
		case <-ctx.Done():
			return nil, fmt.Errorf("%w (last error: %v)", ctx.Err(), err)
		case <-time.After(wait):
		}
		if delay *= 2; delay > 10*time.Second {
			delay = 10 * time.Second
		}
	}
}

// Close closes the connection pool
func (db *TimescaleDB) Close() {
	if db.Pool != nil {
		db.Pool.Close()
		log.Println("[TimescaleDB] Connection pool closed")
	}
}

// LogPoolStats logs current connection pool statistics
func (db *TimescaleDB) LogPoolStats() {
	if db.Pool == nil {
		return
	}

	stats := db.Pool.Stat()
	total := stats.TotalConns()
	idle := stats.IdleConns()
	acquired := stats.AcquiredConns()
	maxConns := stats.MaxConns()

	if maxConns == 0 {
		log.Printf("[DB] [WARN] Connection pool max_conns is 0\n")
		return
	}

	utilization := float64(total) / float64(maxConns) * 100

	// Determine log level based on utilization
	if utilization > 90 {
		log.Printf("[DB] ⚠️  [WARN] Connection pool: total=%d/%d (%.0f%%), idle=%d, acquired=%d\n",
			total, maxConns, utilization, idle, acquired)
	} else {
		log.Printf("[DB] Connection pool: total=%d/%d (%.0f%%), idle=%d, acquired=%d\n",
			total, maxConns, utilization, idle, acquired)
	}
}

// GetPoolStats returns connection pool statistics as a map
func (db *TimescaleDB) GetPoolStats() map[string]interface{} {
	if db.Pool == nil {
		return map[string]interface{}{"error": "pool is nil"}
	}

	stats := db.Pool.Stat()
	total := stats.TotalConns()
	maxConns := stats.MaxConns()

	if maxConns == 0 {
		return map[string]interface{}{
			"error": "pool max_conns is 0",
		}
	}

	utilization := float64(total) / float64(maxConns) * 100

	health := "healthy"
	if utilization > 95 {
		health = "critical"
	} else if utilization > 90 {
		health = "warning"
	}

	return map[string]interface{}{
		"total_conns":         total,
		"idle_conns":          stats.IdleConns(),
		"acquired_conns":      stats.AcquiredConns(),
		"max_conns":           maxConns,
		"utilization_percent": utilization,
		"health":              health,
	}
}

// GetStats returns connection pool statistics
func (db *TimescaleDB) GetStats() map[string]interface{} {
	if db.Pool == nil {
		return map[string]interface{}{"error": "pool is nil"}
	}

	stats := db.Pool.Stat()
	return map[string]interface{}{
		"total_conns":      stats.TotalConns(),
		"idle_conns":       stats.IdleConns(),
		"acquired_conns":   stats.AcquiredConns(),
		"max_conns":        stats.MaxConns(),
		"acquire_count":    stats.AcquireCount(),
		"acquire_duration": stats.AcquireDuration().String(),
		"empty_acquire":    stats.EmptyAcquireCount(),
		"canceled_acquire": stats.CanceledAcquireCount(),
	}
}
