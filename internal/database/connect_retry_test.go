package database

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestRetryConnectSucceedsOnceDatabaseFinishesStarting(t *testing.T) {
	calls := 0
	want := &TimescaleDB{}
	got, err := retryConnect(context.Background(), time.Second, time.Millisecond, func() (*TimescaleDB, error) {
		calls++
		if calls < 4 {
			return nil, errors.New("connection refused")
		}
		return want, nil
	})
	if err != nil || got != want {
		t.Fatalf("got (%v, %v), want the database after retries", got, err)
	}
	if calls != 4 {
		t.Fatalf("connect attempted %d times, want 4", calls)
	}
}

func TestRetryConnectGivesUpAfterMaxWait(t *testing.T) {
	boom := errors.New("connection refused")
	calls := 0
	start := time.Now()
	_, err := retryConnect(context.Background(), 60*time.Millisecond, 5*time.Millisecond, func() (*TimescaleDB, error) {
		calls++
		return nil, boom
	})
	if !errors.Is(err, boom) {
		t.Fatalf("err = %v, want the last connect error", err)
	}
	if calls < 2 {
		t.Fatalf("only %d attempt(s): a refused connection must be retried", calls)
	}
	if d := time.Since(start); d > time.Second {
		t.Fatalf("waited %v, want about the 60ms bound", d)
	}
}

func TestRetryConnectDoesNotRetryMissingConfiguration(t *testing.T) {
	calls := 0
	_, err := retryConnect(context.Background(), time.Second, time.Millisecond, func() (*TimescaleDB, error) {
		calls++
		return nil, ErrNotConfigured
	})
	if !errors.Is(err, ErrNotConfigured) || calls != 1 {
		t.Fatalf("calls=%d err=%v, want one attempt and ErrNotConfigured", calls, err)
	}
}

func TestRetryConnectStopsWhenContextIsCancelled(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	calls := 0
	_, err := retryConnect(ctx, time.Minute, time.Millisecond, func() (*TimescaleDB, error) {
		calls++
		return nil, errors.New("down")
	})
	if err == nil || calls > 1 {
		t.Fatalf("calls=%d err=%v, want a prompt stop", calls, err)
	}
}
