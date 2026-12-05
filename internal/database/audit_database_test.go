package database

// Audit tests for the database seam. Each test is named after its finding in
// .audit/findings-api.md and asserts the correct behaviour, so it fails until the bug is fixed.

import (
	"context"
	"testing"
	"time"

	"crypto-options-analytics/internal/types"
)

type staticOptions []*types.OptionState

func (o staticOptions) GetOptions(context.Context, string, string) ([]*types.OptionState, error) {
	return o, nil
}

func threeOptions() staticOptions {
	mk := func(name string) *types.OptionState {
		return &types.OptionState{InstrumentName: name, MarkPrice: 0.05, UnderlyingPrice: 100000, MarkIV: 55}
	}
	return staticOptions{mk("BTC-31DEC26-100000-C"), mk("BTC-31DEC26-100000-P"), mk("BTC-31DEC26-110000-C")}
}

// db-01: snapshots_written is bumped before the insert (so a failed snapshot counts) and again
// by len(options) after it (so a good snapshot of 3 options reports 4).
func TestAudit_db01_FailedSnapshotIsNotCountedAsWritten(t *testing.T) {
	_, db := newFakePG(t, "create temp table") // the insert transaction fails
	w := NewPersistenceWorker(threeOptions(), db, time.Minute)
	if err := w.persistSnapshot(); err == nil {
		t.Fatal("expected the snapshot to fail")
	}
	if got := w.GetMetrics()["snapshots_written"]; got != 0 {
		t.Fatalf("snapshots_written = %d after a failed snapshot, want 0", got)
	}
}

func TestAudit_db01_SuccessfulSnapshotCountsOnce(t *testing.T) {
	f, db := newFakePG(t, "")
	w := NewPersistenceWorker(threeOptions(), db, time.Minute)
	if err := w.persistSnapshot(); err != nil {
		t.Fatal(err)
	}
	if n := len(f.Copied()); n != 3 {
		t.Fatalf("fake received %d rows, want 3", n)
	}
	if got := w.GetMetrics()["snapshots_written"]; got != 1 {
		t.Fatalf("snapshots_written = %d after one snapshot of 3 options, want 1", got)
	}
}

// db-02: a non-positive interval is accepted by the constructor and then panics inside the
// worker goroutine (time.NewTicker), which would take the whole server down.
func TestAudit_db02_NonPositiveIntervalDoesNotPanicTheWorker(t *testing.T) {
	_, db := newFakePG(t, "")
	w := NewPersistenceWorker(threeOptions(), db, 0)
	panicked := make(chan any, 1)
	w.wg.Add(1)
	go func() {
		defer func() { panicked <- recover() }()
		w.cancel()
		w.run()
	}()
	if r := <-panicked; r != nil {
		t.Fatalf("worker panicked on a zero interval: %v", r)
	}
}

// db-03: a priced option whose forward is still unknown (UnderlyingPrice 0) is written as a real
// tick. History averages mark_price * underlying_price per bucket, so that row contributes 0 USD
// and drags the bucket's mark price down. A zero forward is not a market observation.
func TestAudit_db03_TickWithoutForwardIsNotPersisted(t *testing.T) {
	f, db := newFakePG(t, "")
	good := &types.OptionState{InstrumentName: "BTC-31DEC26-100000-C", MarkPrice: 0.05, UnderlyingPrice: 100000, MarkIV: 55}
	noFwd := &types.OptionState{InstrumentName: "BTC-31DEC26-100000-P", MarkPrice: 0.05, UnderlyingPrice: 0, MarkIV: 55}
	w := NewPersistenceWorker(staticOptions{good, noFwd}, db, time.Minute)
	if err := w.persistSnapshot(); err != nil {
		t.Fatal(err)
	}
	for _, r := range f.Copied() {
		if r.Underlying == 0 {
			t.Fatalf("persisted %s with underlying_price 0", r.Instrument)
		}
	}
}
