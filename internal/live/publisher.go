// Package live turns store changes into batched updates, at most one per interval.
//
// A batch goes out as soon as the store has changes and the interval since the
// previous batch has passed, so an idle chain costs nothing and a quiet moment
// is not delayed by a timer. Each flush drains the store, encodes one "batch"
// message and hands it to the /ws hub, which fans it out to every client.
package live

import (
	"context"
	"encoding/json"
	"sync/atomic"
	"time"

	"go.uber.org/zap"

	"crypto-options-analytics/internal/logger"
	"crypto-options-analytics/internal/state"
	"crypto-options-analytics/internal/types"
)

// Batch is the wire format sent to browsers (newline-free JSON).
type Batch struct {
	Type string `json:"type"` // "batch"
	TS   int64  `json:"ts"`   // server time, unix ms
	// Seq increases by exactly 1 per batch sent within one Epoch, so a client
	// that sees a jump knows it missed a diff and must resync from a snapshot.
	Seq uint64 `json:"seq"`
	// Epoch is the publisher start time (unix ms); a change means Seq restarted.
	Epoch   int64              `json:"epoch"`
	Index   map[string]float64 `json:"index"`
	Options []types.WireOption `json:"options,omitempty"`
	Removed []string           `json:"removed,omitempty"`
}

type Publisher struct {
	store     *state.Store
	broadcast func(seq uint64, epoch int64, msg []byte)
	interval  time.Duration
	epoch     int64

	seq     atomic.Uint64
	batches atomic.Uint64
	options atomic.Uint64
	bytes   atomic.Uint64
}

func NewPublisher(store *state.Store, broadcast func(seq uint64, epoch int64, msg []byte), interval time.Duration) *Publisher {
	return &Publisher{store: store, broadcast: broadcast, interval: interval, epoch: time.Now().UnixMilli()}
}

// Run publishes until ctx is cancelled. It waits for the store to signal a
// change, sleeps out whatever is left of the minimum interval since the last
// flush (changes keep accumulating meanwhile), then flushes.
func (p *Publisher) Run(ctx context.Context) {
	var last time.Time
	for {
		select {
		case <-ctx.Done():
			return
		case <-p.store.Changed():
		}
		if wait := p.interval - time.Since(last); wait > 0 {
			timer := time.NewTimer(wait)
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-timer.C:
			}
		}
		last = time.Now()
		p.flush()
	}
}

func (p *Publisher) flush() {
	c := p.store.Drain()
	if c.Empty() {
		return
	}
	// Seq is only consumed once the batch is encoded, so a marshal failure
	// cannot leave a hole that clients would mistake for a dropped message.
	seq := p.seq.Load() + 1
	msg, err := json.Marshal(Batch{Type: "batch", TS: time.Now().UnixMilli(), Seq: seq, Epoch: p.epoch, Index: c.Index, Options: types.ToWire(c.Options), Removed: c.Removed})
	if err != nil {
		logger.Log.Error("Failed to encode batch", zap.Error(err))
		return
	}
	p.seq.Store(seq)
	p.batches.Add(1)
	p.options.Add(uint64(len(c.Options)))
	p.bytes.Add(uint64(len(msg)))

	p.broadcast(seq, p.epoch, msg)
}

// Metrics is exposed on /api/metrics.
func (p *Publisher) Metrics() map[string]any {
	return map[string]any{
		"interval_ms":     p.interval.Milliseconds(),
		"batches":         p.batches.Load(),
		"last_seq":        p.seq.Load(),
		"epoch":           p.epoch,
		"options_sent":    p.options.Load(),
		"bytes_published": p.bytes.Load(),
	}
}
