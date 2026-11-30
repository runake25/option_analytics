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
