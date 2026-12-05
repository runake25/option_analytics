package live

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"crypto-options-analytics/internal/state"
	"crypto-options-analytics/internal/types"
)

func TestBatchUsesCompactWireOptions(t *testing.T) {
	o := types.OptionState{InstrumentName: "BTC-28NOV25-100000-C", Underlying: "BTC", Strike: 100000, Rho: 1.5, TheoreticalPrice: 2}
	b, err := json.Marshal(Batch{Type: "batch", Index: map[string]float64{"BTC": 1}, Options: types.ToWire([]types.OptionState{o})})
	if err != nil {
		t.Fatal(err)
	}
	s := string(b)
	if !strings.Contains(s, `"instrument_name":"BTC-28NOV25-100000-C"`) || strings.Contains(s, `"rho"`) || strings.Contains(s, `"theoretical_price"`) {
		t.Fatalf("unexpected batch JSON: %s", s)
	}
}

func TestFlushAssignsConsecutiveSeqAndStableEpoch(t *testing.T) {
	store := state.New()
	var got [][]byte
	p := NewPublisher(store, nil, func(b []byte) { got = append(got, b) }, time.Second)

	for i := 0; i < 3; i++ {
		store.ApplyIndex("BTC", float64(100+i), 1)
		p.flush(context.Background())
	}
	// An empty drain sends nothing and must not consume a seq.
	p.flush(context.Background())
	store.ApplyIndex("BTC", 200, 1)
	p.flush(context.Background())

	if len(got) != 4 {
		t.Fatalf("expected 4 batches, got %d", len(got))
	}
	var epoch int64
	for i, raw := range got {
		var b Batch
		if err := json.Unmarshal(raw, &b); err != nil {
			t.Fatal(err)
		}
		if b.Seq != uint64(i+1) {
			t.Fatalf("batch %d: seq = %d, want %d", i, b.Seq, i+1)
		}
		if i == 0 {
			epoch = b.Epoch
		}
		if b.Epoch == 0 || b.Epoch != epoch {
			t.Fatalf("batch %d: epoch = %d, want stable %d", i, b.Epoch, epoch)
		}
		if !strings.Contains(string(raw), `"seq":`) || !strings.Contains(string(raw), `"epoch":`) {
			t.Fatalf("seq/epoch missing from JSON: %s", raw)
		}
	}
	m := p.Metrics()
	if m["last_seq"] != uint64(4) || m["epoch"] != epoch {
		t.Fatalf("metrics seq/epoch = %v/%v", m["last_seq"], m["epoch"])
	}
}

type stamped struct {
	at  time.Time
	msg []byte
}

func TestRunFlushesPromptlyThenCoalescesWithinTheMinInterval(t *testing.T) {
	const interval = 200 * time.Millisecond
	store := state.New()
	out := make(chan stamped, 16)
	p := NewPublisher(store, nil, func(b []byte) { out <- stamped{time.Now(), b} }, interval)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go p.Run(ctx)

	// Idle store: nothing is published.
	select {
	case m := <-out:
		t.Fatalf("batch with no changes: %s", m.msg)
	case <-time.After(interval + 50*time.Millisecond):
	}

	// The first change goes out well before one interval has passed.
	t0 := time.Now()
	store.ApplyIndex("BTC", 100, 1)
	first := recv(t, out)
	if d := first.at.Sub(t0); d > interval/2 {
		t.Fatalf("first change took %v to publish, want prompt (interval %v)", d, interval)
	}

	// A burst right after is held until the interval since the last flush, and
	// goes out as one batch carrying the latest values.
	for i := 1; i <= 5; i++ {
		store.ApplyIndex("BTC", float64(100+i), 1)
		store.ApplyIndex("ETH", float64(10+i), 1)
	}
	second := recv(t, out)
	if gap := second.at.Sub(first.at); gap < interval-20*time.Millisecond {
		t.Fatalf("batches %v apart, want at least ~%v", gap, interval)
	}
	var b Batch
	if err := json.Unmarshal(second.msg, &b); err != nil {
		t.Fatal(err)
	}
	if b.Seq != 2 || b.Index["BTC"] != 105 || b.Index["ETH"] != 15 {
		t.Fatalf("second batch should coalesce the burst: %+v", b)
	}
	select {
	case m := <-out:
		t.Fatalf("burst was split into several batches: %s", m.msg)
	case <-time.After(interval + 50*time.Millisecond):
	}
}

func recv(t *testing.T, ch <-chan stamped) stamped {
	t.Helper()
	select {
	case m := <-ch:
		return m
	case <-time.After(2 * time.Second):
		t.Fatal("no batch published")
		return stamped{}
	}
}
