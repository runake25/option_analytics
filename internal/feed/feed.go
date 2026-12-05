// Package feed ingests Deribit market data into the in-memory state store.
//
// Every option streams from its own ticker.{instrument}.100ms channel (mark, IV,
// forward, open interest, volume and aggregated quotes) and its real-time
// quote.{instrument} channel (best bid/ask and sizes, unaggregated), plus
// deribit_price_index for spot. The store keeps whichever quote has the newest
// exchange timestamp. The channels are spread over FEED_SHARDS WebSocket connections that
// share nothing but the store. Greeks and bid/ask IV are derived locally with
// Black-76 (see compute.Black76Greeks).
//
// The instrument universe is listed over REST at start and every UniverseRefresh.
// When the set changes, only the shards whose channels changed reconnect.
package feed

import (
	"context"
	"fmt"
	"hash/fnv"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"go.uber.org/zap"

	"crypto-options-analytics/internal/deribit"
	"crypto-options-analytics/internal/logger"
	"crypto-options-analytics/internal/metrics"
	"crypto-options-analytics/internal/parser"
	"crypto-options-analytics/internal/state"
)

const DeribitWSURL = "wss://www.deribit.com/ws/api/v2"

type Config struct {
	Currencies        []string // e.g. BTC, ETH
	ExpiryMonths      int      // track expiries up to this many months out; 0 = no limit
	MaxStrikeDistance float64  // keep strikes within this fraction of spot; 0 = no limit
	UniverseRefresh   time.Duration
	Shards            int    // Deribit connections; the channels are split across them
	WSURL             string // defaults to DeribitWSURL
}

type Feed struct {
	cfg       Config
	store     *state.Store
	latency   *metrics.LatencyTracker
	freshness *metrics.FreshnessTracker

	// mu guards the universe, the running shards and the bootstrap flag.
	mu           sync.Mutex
	names        []string // sorted instrument names the streams should cover
	runCtx       context.Context
	running      []*shardRun // by shard id; nil where a shard has no channels
	bootstrapped bool
	load         func() error // lists the universe; LoadUniverse, replaced in tests

	// Counters shared by all shards.
	shardsUp   atomic.Int64 // connections that have delivered data
	shards     atomic.Int64 // shard connections running
	messages   atomic.Uint64
	byChannel  [numKinds]atomic.Uint64 // messages per channel type, indexed by kind
	reconnects atomic.Uint64
	channels   atomic.Int64 // channels Deribit has acknowledged
}

// shardRun is one running shard connection and the channels it carries.
type shardRun struct {
	channels []string
	cancel   context.CancelFunc
	done     chan struct{}
	lastData atomic.Int64 // unix nanos of the last market data this shard delivered; 0 = none yet
}

func (r *shardRun) stop() {
	r.cancel()
	<-r.done
}

func New(cfg Config, store *state.Store, latency *metrics.LatencyTracker, freshness *metrics.FreshnessTracker) *Feed {
	cfg.Shards = max(cfg.Shards, 1)
	if cfg.UniverseRefresh <= 0 {
		cfg.UniverseRefresh = 10 * time.Minute
	}
	if cfg.WSURL == "" {
		cfg.WSURL = DeribitWSURL
	}
	f := &Feed{cfg: cfg, store: store, latency: latency, freshness: freshness}
	f.load = f.LoadUniverse
	return f
}

// LoadUniverse lists the instruments, hands the set to the store and the
// streams, and on the first call seeds the store with a REST book snapshot so
// the API has data before the first ticker arrives. Run retries it until it
// succeeds once. Later calls only change what is tracked, because a REST snapshot is older
// than what the streams have already delivered.
func (f *Feed) LoadUniverse() error {
	var names []string
	var books []deribit.BookSummary
	for _, ccy := range f.cfg.Currencies {
		spot, err := deribit.GetIndexPrice(ccy)
		if err != nil {
			return fmt.Errorf("%s index price: %w", ccy, err)
		}
		instruments, summaries, err := deribit.FetchInstrumentsWithVolume(ccy, "option")
		if err != nil {
			return fmt.Errorf("%s instruments: %w", ccy, err)
		}
		filtered := deribit.FilterByExpiration(instruments, f.cfg.ExpiryMonths)
		filtered = deribit.FilterByStrikeDistance(filtered, spot, f.cfg.MaxStrikeDistance)
		names = append(names, deribit.GetInstrumentNames(filtered)...)
		books = append(books, summaries...)
		f.store.ApplyIndex(ccy, spot, time.Now().UnixMilli())
	}
	if len(names) == 0 {
		return fmt.Errorf("no instruments match the configured filters")
	}
	if err := parser.PrePopulateCache(names); err != nil {
		logger.Log.Warn("Some instrument names failed to parse", zap.Error(err))
	}
	f.store.SetUniverse(names)
	f.mu.Lock()
	first := !f.bootstrapped
	f.bootstrapped = true
	f.mu.Unlock()
	if first {
		f.store.ApplyBookSummary(books)
	}
	tracked, priced, _ := f.store.Stats()
	logger.Log.Info("Instrument universe loaded", zap.Int("tracked", tracked), zap.Int("priced", priced))
	if f.setInstruments(names) {
		logger.Log.Info("Stream channel set changed", zap.Int("instruments", len(names)))
	}
	return nil
}

// setInstruments makes names the set the streams cover. Calling it again with
// the same set does nothing.
func (f *Feed) setInstruments(names []string) bool {
	names = slices.Clone(names)
	slices.Sort(names)
	names = slices.Compact(names)

	f.mu.Lock()
	defer f.mu.Unlock()
	if slices.Equal(names, f.names) {
		return false
	}
	f.names = names
	f.restartStreamsLocked()
	return true
}

// restartStreamsLocked brings the shards in line with f.names. A shard whose
// channel list is unchanged keeps its connection, so adding a strike or pruning
// an expiry only interrupts the shards those instruments hash to.
func (f *Feed) restartStreamsLocked() {
	if f.runCtx == nil || f.runCtx.Err() != nil {
		f.stopStreamsLocked()
		return
	}
	parts := partition(f.names, f.cfg.Currencies, f.cfg.Shards)
	if len(f.running) != len(parts) {
		f.stopStreamsLocked()
		f.running = make([]*shardRun, len(parts))
	}
	n := 0
	for id, channels := range parts {
		if r := f.running[id]; r != nil {
			if slices.Equal(r.channels, channels) {
				n++
				continue
			}
			r.stop()
			f.running[id] = nil
		}
		if len(channels) == 0 {
			continue
		}
		ctx, cancel := context.WithCancel(f.runCtx)
		r := &shardRun{channels: channels, cancel: cancel, done: make(chan struct{})}
		go func() {
			defer close(r.done)
			f.runShard(ctx, id, r)
		}()
		f.running[id] = r
		n++
	}
	f.shards.Store(int64(n))
}

// stopStreamsLocked closes every shard connection and waits for them.
func (f *Feed) stopStreamsLocked() {
	for id, r := range f.running {
		if r != nil {
			r.stop()
			f.running[id] = nil
		}
	}
	f.shards.Store(0)
}

// partition splits the channels over shards deterministically: an instrument
// (its ticker and its quote channel) always lands on the shard its name hashes
// to, so the split does not depend on listing order. The spot index channels ride on shard 0.
func partition(names, currencies []string, shards int) [][]string {
	out := make([][]string, max(shards, 1))
	for _, n := range names {
		h := fnv.New32a()
		h.Write([]byte(n))
		i := int(h.Sum32() % uint32(len(out)))
		out[i] = append(out[i], "ticker."+n+".100ms", "quote."+n)
	}
	for _, ccy := range currencies {
		out[0] = append(out[0], "deribit_price_index."+strings.ToLower(ccy)+"_usd")
	}
	return out
}

// Run blocks until ctx is cancelled. If no universe has been loaded yet (Deribit
// was unreachable at start), it keeps retrying with capped backoff, so the
// service serves HTTP throughout and starts streaming as soon as Deribit
// answers. Then it starts the streams and keeps the universe fresh.
func (f *Feed) Run(ctx context.Context) {
	for backoff := initialBackoff; !f.loaded(); backoff = min(backoff*2, maxBackoff) {
		err := f.load()
		if err == nil {
			break
		}
		logger.Log.Warn("Instrument listing failed, retrying", zap.Error(err), zap.Duration("retry_in", backoff))
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
	}

	f.mu.Lock()
	f.runCtx = ctx
	f.restartStreamsLocked()
	f.mu.Unlock()

	go f.every(ctx, time.Minute, f.pruneExpired)
	go f.every(ctx, f.cfg.UniverseRefresh, func(context.Context) {
		if err := f.load(); err != nil {
			logger.Log.Warn("Universe refresh failed", zap.Error(err))
		}
	})

	<-ctx.Done()
	f.mu.Lock()
	f.stopStreamsLocked()
	f.mu.Unlock()
}

func (f *Feed) every(ctx context.Context, d time.Duration, fn func(context.Context)) {
	t := time.NewTicker(d)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			fn(ctx)
		}
	}
}

// pruneExpired drops expired options from the store and from the channel set, so
// no connection is asked to subscribe to an instrument that no longer exists.
func (f *Feed) pruneExpired(context.Context) {
	f.store.PruneExpired()
	now := time.Now()
	f.mu.Lock()
	live := make([]string, 0, len(f.names))
	for _, n := range f.names {
		if p, err := parser.GetParsedInstrument(n); err != nil || p.ExpirationTime.After(now) {
			live = append(live, n)
		}
	}
	f.mu.Unlock()
	f.setInstruments(live)
}

// loaded reports whether a universe has been listed at least once.
func (f *Feed) loaded() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.names) > 0
}

// freshWindow is how recently every shard must have delivered market data for
// the feed to count as connected. Longer than a reconnect blip (~1-3 s), so one
// connection cycling does not fail readiness while the rest of the chain flows;
// shorter than the data-age limit, so a shard that stays dark does. A variable
// so tests can shorten it.
var freshWindow = 10 * time.Second

// Connected reports whether every running shard has delivered market data
// within freshWindow: the whole chain is live, not merely every socket open.
func (f *Feed) Connected() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	n := 0
	for _, r := range f.running {
		if r == nil {
			continue
		}
		n++
		last := r.lastData.Load()
		if last == 0 || time.Since(time.Unix(0, last)) > freshWindow {
			return false
		}
	}
	return n > 0
}

// Status is exposed on /api/metrics and /health/ready.
func (f *Feed) Status() map[string]any {
	tracked, priced, last := f.store.Stats()
	age := -1.0
	if !last.IsZero() {
		age = time.Since(last).Seconds()
	}
	return map[string]any{
		"connected": f.Connected(),
		"channels":  f.channels.Load(),
		"shards":    f.shards.Load(),
		"messages":  f.messages.Load(),
		"messages_by_channel": map[string]uint64{
			"ticker": f.byChannel[kindTicker].Load(),
			"quote":  f.byChannel[kindQuote].Load(),
			"index":  f.byChannel[kindIndex].Load(),
		},
		"reconnects":       f.reconnects.Load(),
		"tracked":          tracked,
		"priced":           priced,
		"data_age_seconds": age,
	}
}
