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
	config.MaxConns = 25                               // Maximum connections
	config.MinConns = 5                                // Minimum idle connections
	config.MaxConnLifetime = time.Hour                 // Recycle connections after 1 hour
	config.MaxConnIdleTime = 30 * time.Minute          // Close idle connections after 30 min
	config.HealthCheckPeriod = time.Minute             // Health check every minute
	config.ConnConfig.ConnectTimeout = 5 * time.Second // Connection timeout

	// The pool connects lazily and reconnects by itself, so a database that is
	// down now (still booting, restarting) costs history only while it is down.
	// Startup never waits on it and nothing needs restarting when it returns.
	pool, err := pgxpool.NewWithConfig(context.Background(), config)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrNotConfigured, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := pool.Ping(ctx); err != nil {
		log.Printf("[TimescaleDB] not reachable yet, history resumes when it is: %v", err)
	} else {
		log.Printf("[TimescaleDB] Connected (max_conns=%d, min_conns=%d)", config.MaxConns, config.MinConns)
	}

	db := &TimescaleDB{Pool: pool}

	// Log initial pool stats
	db.LogPoolStats()

	return db, nil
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
