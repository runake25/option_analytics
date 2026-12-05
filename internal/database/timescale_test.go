package database

import (
	"context"
	"testing"
	"time"
)

// A database that is down when the backend starts must not delay startup or
// disable history for the life of the process: the pool is created anyway and
// connects when the database answers.
func TestDatabaseDownAtStartStillYieldsAPool(t *testing.T) {
	t.Setenv("TIMESCALEDB_URL", "postgres://u:p@127.0.0.1:1/db?sslmode=disable")
	start := time.Now()
	db, err := NewTimescaleDB()
	if err != nil || db == nil {
		t.Fatalf("NewTimescaleDB with the database down = %v, %v; want a pool and no error", db, err)
	}
	defer db.Close()
	if took := time.Since(start); took > 5*time.Second {
		t.Errorf("startup waited %v for a database that is down", took)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if db.Pool.Ping(ctx) == nil {
		t.Error("ping succeeded against a closed port")
	}
}

func TestMissingDatabaseURLIsNotConfigured(t *testing.T) {
	t.Setenv("TIMESCALEDB_URL", "")
	if db, err := NewTimescaleDB(); db != nil || err == nil {
		t.Fatalf("unset URL = %v, %v; want nil and ErrNotConfigured", db, err)
	}
}
