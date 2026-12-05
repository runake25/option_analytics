// Package live turns store changes into batched updates, at most one per interval.
//
// A batch goes out as soon as the store has changes and the interval since the
// previous batch has passed, so an idle chain costs nothing and a quiet moment
// is not delayed by a timer. Each flush drains the store and, in a single Redis
// pipeline:
//   - HSETs the changed options into the options:latest hash (warm-restart state),
//   - HDELs instruments that expired or left the universe,
//   - PUBLISHes one "batch" message that every backend /ws hub fans out.
//
// If Redis is unreachable the batch is handed straight to the local hub, so a
// Redis outage degrades to single-instance behaviour instead of a frozen UI.
package live

import (
	"context"
	"encoding/json"
	"fmt"
	"sync/atomic"
	"time"

	"github.com/redis/go-redis/v9"
	"go.uber.org/zap"

	"crypto-options-analytics/internal/logger"
	"crypto-options-analytics/internal/state"
	"crypto-options-analytics/internal/types"
)

const (
	LatestKey     = "options:latest"
	UpdateChannel = "option_updates"
	latestTTL     = 24 * time.Hour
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
	store    *state.Store
	rdb      *redis.Client // nil when Redis is not configured
	local    func([]byte)  // fallback fan-out when Redis is unavailable
	interval time.Duration
	epoch    int64

	seq       atomic.Uint64
	batches   atomic.Uint64
	options   atomic.Uint64
	bytes     atomic.Uint64
	fallbacks atomic.Uint64
	lastErr   atomic.Value // string
}

func NewPublisher(store *state.Store, rdb *redis.Client, local func([]byte), interval time.Duration) *Publisher {
	return &Publisher{store: store, rdb: rdb, local: local, interval: interval, epoch: time.Now().UnixMilli()}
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
		p.flush(ctx)
	}
}

func (p *Publisher) flush(ctx context.Context) {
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

	if p.rdb == nil {
		p.local(msg)
		return
	}
	if err := p.writeRedis(ctx, c, msg); err != nil {
		p.fallbacks.Add(1)
		p.lastErr.Store(err.Error())
		logger.Log.Warn("Redis publish failed, broadcasting locally", zap.Error(err))
		p.local(msg)
	}
}

func (p *Publisher) writeRedis(ctx context.Context, c state.Changes, msg []byte) error {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	pipe := p.rdb.Pipeline()
	if len(c.Options) > 0 {
		fields := make([]any, 0, 2*len(c.Options))
		for i := range c.Options {
			b, err := json.Marshal(&c.Options[i])
			if err != nil {
				return err
			}
			fields = append(fields, c.Options[i].InstrumentName, b)
		}
		pipe.HSet(ctx, LatestKey, fields...)
		pipe.Expire(ctx, LatestKey, latestTTL)
	}
	if len(c.Removed) > 0 {
		pipe.HDel(ctx, LatestKey, c.Removed...)
	}
	pipe.Publish(ctx, UpdateChannel, msg)
	_, err := pipe.Exec(ctx)
	return err
}

// LoadLatest reads the last published state, used to warm the store on boot.
func LoadLatest(ctx context.Context, rdb *redis.Client) ([]types.OptionState, error) {
	raw, err := rdb.HGetAll(ctx, LatestKey).Result()
	if err != nil {
		return nil, err
	}
	out := make([]types.OptionState, 0, len(raw))
	for name, v := range raw {
		var o types.OptionState
		if err := json.Unmarshal([]byte(v), &o); err != nil {
			return nil, fmt.Errorf("decode %s: %w", name, err)
		}
		out = append(out, o)
	}
	return out, nil
}

// Metrics is exposed on /api/metrics.
func (p *Publisher) Metrics() map[string]any {
	m := map[string]any{
		"interval_ms":      p.interval.Milliseconds(),
		"batches":          p.batches.Load(),
		"last_seq":         p.seq.Load(),
		"epoch":            p.epoch,
		"options_sent":     p.options.Load(),
		"bytes_published":  p.bytes.Load(),
		"redis_fallbacks":  p.fallbacks.Load(),
		"redis_configured": p.rdb != nil,
	}
	if e, ok := p.lastErr.Load().(string); ok {
		m["last_redis_error"] = e
	}
	return m
}
