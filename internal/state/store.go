// Package state holds the live option chain in process memory.
//
// The store is the single writer-side source of truth: the Deribit feed applies
// updates to it, and a publisher drains the set of changed instruments once per
// tick to Redis. Readers (REST handlers, the browser WebSocket snapshot, the
// persistence worker) get copies, so nothing outside this package can mutate state.
package state

import (
	"context"
	"sort"
	"strings"
	"sync"
	"time"

	"crypto-options-analytics/internal/compute"
	"crypto-options-analytics/internal/deribit"
	"crypto-options-analytics/internal/parser"
	"crypto-options-analytics/internal/types"
)

// A quote's implied vol is only shown when one price tick moves it by at most this
// many vol points. Deep in-the-money and nearly expired options have almost no
// vega, so bisection on their bid/ask returns noise (hundreds of percent).
const maxIVPerTick = 2.0

// Deribit's option tick size, in coin (BTC and ETH options both quote to 0.0001).
const priceTick = 0.0001

// Ticker is the payload of Deribit's ticker.{instrument}.100ms channel, reduced
// to the fields the store keeps. Prices are in coin, mark_iv is in percent, and
// an empty side of the book arrives as price 0 and amount 0.
type Ticker struct {
	InstrumentName  string  `json:"instrument_name"`
	Timestamp       int64   `json:"timestamp"` // exchange time, unix ms
	MarkPrice       float64 `json:"mark_price"`
	MarkIV          float64 `json:"mark_iv"`
	BestBidPrice    float64 `json:"best_bid_price"`
	BestBidAmount   float64 `json:"best_bid_amount"`
	BestAskPrice    float64 `json:"best_ask_price"`
	BestAskAmount   float64 `json:"best_ask_amount"`
	UnderlyingPrice float64 `json:"underlying_price"` // forward the option is priced off
	OpenInterest    float64 `json:"open_interest"`
	Stats           struct {
		VolumeUSD float64 `json:"volume_usd"`
	} `json:"stats"`
}

// Quote is the payload of Deribit's real-time quote.{instrument} channel: the
// best bid and ask, unaggregated. An empty side arrives as price 0 and amount 0
// (or null, which decodes to the same).
type Quote struct {
	InstrumentName string  `json:"instrument_name"`
	Timestamp      int64   `json:"timestamp"` // exchange time, unix ms
	BestBidPrice   float64 `json:"best_bid_price"`
	BestBidAmount  float64 `json:"best_bid_amount"`
	BestAskPrice   float64 `json:"best_ask_price"`
	BestAskAmount  float64 `json:"best_ask_amount"`
}

type entry struct {
	opt types.OptionState
	// quoteTS is the exchange time of the quotes now in opt. Tickers and quote
	// messages both carry quotes and can arrive out of order across connections;
	// the newest exchange time wins, never the latest arrival.
	quoteTS int64
}

// Store is safe for concurrent use.
type Store struct {
	mu           sync.RWMutex
	entries      map[string]*entry
	index        map[string]float64 // "BTC" -> spot index price
	dirty        map[string]struct{}
	removed      map[string]struct{}
	indexChanged bool
	changed      chan struct{} // capacity 1: a token means Drain has something to return
	lastData     time.Time
	now          func() time.Time
}

func New() *Store {
	return &Store{
		entries: make(map[string]*entry),
		index:   make(map[string]float64),
		dirty:   make(map[string]struct{}),
		removed: make(map[string]struct{}),
		changed: make(chan struct{}, 1),
		now:     time.Now,
	}
}

// SetUniverse makes names the exact set of tracked instruments.
func (s *Store) SetUniverse(names []string) {
	want := make(map[string]struct{}, len(names))
	for _, n := range names {
		want[n] = struct{}{}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for n := range s.entries {
		if _, ok := want[n]; !ok {
			s.removeLocked(n)
		}
	}
	for n := range want {
		if _, ok := s.entries[n]; ok {
			continue
		}
		if e := newEntry(n); e != nil {
			s.entries[n] = e
		}
	}
}

// Seed loads a previously published state (e.g. from Redis after a restart) so
// the API can serve last-known data before Deribit answers. Instruments that are
// not yet tracked are added; the next SetUniverse drops any that no longer
// qualify, and live updates overwrite seeded values.
func (s *Store) Seed(opts []types.OptionState) int {
	now := s.now()
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for _, o := range opts {
		e, ok := s.entries[o.InstrumentName]
		if !ok {
			if e = newEntry(o.InstrumentName); e == nil || !e.opt.ExpirationTime.After(now) {
				continue
			}
			s.entries[o.InstrumentName] = e
		}
		if e.opt.MarkPrice != 0 {
			continue
		}
		meta := e.opt
		e.opt = o
		e.opt.Underlying, e.opt.Strike, e.opt.OptionType = meta.Underlying, meta.Strike, meta.OptionType
		e.opt.Expiration, e.opt.ExpirationTime = meta.Expiration, meta.ExpirationTime
		if o.Timestamp.After(s.lastData) {
			s.lastData = o.Timestamp
		}
		n++
	}
	return n
}

// ApplyIndex records a spot index price for a currency ("BTC").
func (s *Store) ApplyIndex(currency string, price float64, ts int64) {
	if price <= 0 {
		return
	}
	s.mu.Lock()
	if s.index[currency] != price {
		s.index[currency] = price
		s.indexChanged = true
		s.signalLocked()
	}
	s.touchLocked(ts)
	s.mu.Unlock()
}

// ApplyBookSummary applies a full REST snapshot: quotes, open interest, volume
// and the forward of each option. Only the bootstrap load uses it.
func (s *Store) ApplyBookSummary(rows []deribit.BookSummary) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range rows {
		r := &rows[i]
		e, ok := s.entries[r.InstrumentName]
		if !ok {
			continue
		}
		o := &e.opt
		o.BidPrice, o.AskPrice = r.BidPrice, r.AskPrice
		o.OpenInterest, o.VolumeUSD = r.OpenInterest, r.VolumeUSD
		if r.UnderlyingPrice > 0 {
			o.UnderlyingPrice = r.UnderlyingPrice
		}
		if r.MarkPrice > 0 {
			o.MarkPrice, o.MarkIV = r.MarkPrice, r.MarkIV
		}
		if r.CreationTimestamp > 0 {
			o.Timestamp = time.UnixMilli(r.CreationTimestamp).UTC()
			s.touchLocked(r.CreationTimestamp)
		}
		s.recomputeLocked(e)
		s.quoteIVLocked(e, r.UnderlyingPrice)
	}
}

// quoteIVLocked solves bid/ask IV against the forward and clock of the update
// that delivered the quotes, so spot ticks between updates do not move them.
func (s *Store) quoteIVLocked(e *entry, forward float64) {
	o := &e.opt
	o.BidIV, o.AskIV = 0, 0
	T := o.DaysToExpiry / 365
	if forward <= 0 || T <= 0 {
		return
	}
	isCall := o.OptionType == "call"
	g := compute.Black76Greeks(forward, o.Strike, T, o.MarkIV/100, isCall)
	if g.Vega <= 0 || priceTick*forward/g.Vega > maxIVPerTick {
		return
	}
	o.BidIV = compute.ImpliedVol(o.BidPrice*forward, forward, o.Strike, T, isCall) * 100
	o.AskIV = compute.ImpliedVol(o.AskPrice*forward, forward, o.Strike, T, isCall) * 100
}

// ApplyTicker applies one option's streaming ticker: mark, IV, quotes and sizes,
// the forward, open interest and volume. Greeks and bid/ask IV are re-derived
// from that same forward, so every field of the option is from one instant.
func (s *Store) ApplyTicker(t *Ticker) {
	s.mu.Lock()
	defer s.mu.Unlock()
	e, ok := s.entries[t.InstrumentName]
	if !ok || t.MarkPrice <= 0 {
		return
	}
	o := &e.opt
	o.MarkPrice, o.MarkIV = t.MarkPrice, t.MarkIV
	if t.Timestamp >= e.quoteTS {
		e.quoteTS = t.Timestamp
		o.BidPrice, o.BidSize = t.BestBidPrice, sideSize(t.BestBidPrice, t.BestBidAmount)
		o.AskPrice, o.AskSize = t.BestAskPrice, sideSize(t.BestAskPrice, t.BestAskAmount)
	}
	o.OpenInterest, o.VolumeUSD = t.OpenInterest, t.Stats.VolumeUSD
	if t.UnderlyingPrice > 0 {
		o.UnderlyingPrice = t.UnderlyingPrice
	}
	if t.Timestamp > 0 {
		o.Timestamp = time.UnixMilli(t.Timestamp).UTC()
		s.touchLocked(t.Timestamp)
	}
	s.recomputeLocked(e)
	s.quoteIVLocked(e, o.UnderlyingPrice)
}

// ApplyQuote applies a real-time best bid/ask. It is ignored when the option's
// quotes already come from a later exchange time, so a stale ticker or a quote
// that overtook a newer one on another connection cannot move quotes backwards.
// Bid/ask IV is re-solved on the option's current forward and mark IV.
func (s *Store) ApplyQuote(q *Quote) {
	s.mu.Lock()
	defer s.mu.Unlock()
	e, ok := s.entries[q.InstrumentName]
	if !ok || q.Timestamp < e.quoteTS {
		return
	}
	e.quoteTS = q.Timestamp
	o := &e.opt
	o.BidPrice, o.BidSize = q.BestBidPrice, sideSize(q.BestBidPrice, q.BestBidAmount)
	o.AskPrice, o.AskSize = q.BestAskPrice, sideSize(q.BestAskPrice, q.BestAskAmount)
	s.touchLocked(q.Timestamp)
	s.quoteIVLocked(e, o.UnderlyingPrice)
	s.markDirtyLocked(o.InstrumentName)
}

// sideSize is the resting size of one side, 0 when that side is empty.
func sideSize(price, amount float64) float64 {
	if price <= 0 {
		return 0
	}
	return amount
}

// PruneExpired drops instruments that have reached expiry.
func (s *Store) PruneExpired() {
	now := s.now()
	s.mu.Lock()
	defer s.mu.Unlock()
	for n, e := range s.entries {
		if !e.opt.ExpirationTime.After(now) {
			s.removeLocked(n)
		}
	}
}

// Changes is what happened since the previous Drain.
type Changes struct {
	Options      []types.OptionState
	Removed      []string
	Index        map[string]float64
	IndexChanged bool
}

func (c Changes) Empty() bool {
	return len(c.Options) == 0 && len(c.Removed) == 0 && !c.IndexChanged
}

// Drain returns and clears the pending changes.
func (s *Store) Drain() Changes {
	s.mu.Lock()
	defer s.mu.Unlock()
	c := Changes{Index: s.indexLocked(), IndexChanged: s.indexChanged}
	for n := range s.dirty {
		if e, ok := s.entries[n]; ok && e.opt.MarkPrice > 0 {
			c.Options = append(c.Options, e.opt)
		}
	}
	for n := range s.removed {
		c.Removed = append(c.Removed, n)
	}
	clear(s.dirty)
	clear(s.removed)
	s.indexChanged = false
	return c
}

// GetOptions returns copies of priced options, filtered by underlying ("BTC")
// and type ("call"/"put"); empty filters match everything. Sorted by name.
func (s *Store) GetOptions(_ context.Context, underlying, optionType string) ([]*types.OptionState, error) {
	s.mu.RLock()
	out := make([]*types.OptionState, 0, len(s.entries))
	for _, e := range s.entries {
		o := e.opt
		if o.MarkPrice <= 0 ||
			(underlying != "" && !strings.EqualFold(o.Underlying, underlying)) ||
			(optionType != "" && !strings.EqualFold(o.OptionType, optionType)) {
			continue
		}
		out = append(out, &o)
	}
	s.mu.RUnlock()
	sort.Slice(out, func(i, j int) bool { return out[i].InstrumentName < out[j].InstrumentName })
	return out, nil
}

// IndexPrices returns spot index prices keyed by currency.
func (s *Store) IndexPrices() map[string]float64 {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.indexLocked()
}

// Stats reports the tracked universe size and the age of the newest data point.
func (s *Store) Stats() (tracked, priced int, lastData time.Time) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, e := range s.entries {
		if e.opt.MarkPrice > 0 {
			priced++
		}
	}
	return len(s.entries), priced, s.lastData
}

func newEntry(name string) *entry {
	p, err := parser.GetParsedInstrument(name)
	if err != nil || p.Strike <= 0 || p.ExpirationTime.IsZero() {
		return nil
	}
	return &entry{opt: types.OptionState{
		InstrumentName: name,
		Underlying:     p.Underlying,
		Strike:         p.Strike,
		Expiration:     p.Expiration,
		ExpirationTime: p.ExpirationTime,
		OptionType:     p.OptionType,
	}}
}

func (s *Store) removeLocked(name string) {
	delete(s.entries, name)
	delete(s.dirty, name)
	s.removed[name] = struct{}{}
	s.signalLocked()
}

func (s *Store) markDirtyLocked(name string) {
	s.dirty[name] = struct{}{}
	s.signalLocked()
}

// signalLocked wakes the publisher without ever blocking a writer: if a token
// is already waiting, the publisher will see this change in the same Drain.
func (s *Store) signalLocked() {
	select {
	case s.changed <- struct{}{}:
	default:
	}
}

// Changed delivers a token when changes are pending. After a receive, call
// Drain; one token can cover many changes, and a token may arrive for changes
// an earlier Drain already took, so an empty Drain is normal.
func (s *Store) Changed() <-chan struct{} { return s.changed }

func (s *Store) touchLocked(tsMillis int64) {
	if t := time.UnixMilli(tsMillis); t.After(s.lastData) {
		s.lastData = t
	}
}

func (s *Store) indexLocked() map[string]float64 {
	m := make(map[string]float64, len(s.index))
	for k, v := range s.index {
		m[k] = v
	}
	return m
}

// recomputeLocked derives every computed field from mark, IV, forward and quotes.
func (s *Store) recomputeLocked(e *entry) {
	o := &e.opt
	ref := o.Timestamp
	if ref.IsZero() {
		ref = s.now()
	}
	o.DaysToExpiry = o.ExpirationTime.Sub(ref).Hours() / 24
	F, K, sigma := o.UnderlyingPrice, o.Strike, o.MarkIV/100
	T := o.DaysToExpiry / 365
	isCall := o.OptionType == "call"

	o.MarkPriceUSD = o.MarkPrice * F
	g := compute.Black76Greeks(F, K, T, sigma, isCall)
	o.Delta, o.Gamma, o.Vega, o.Theta, o.Rho = g.Delta, g.Gamma, g.Vega, g.Theta, g.Rho
	// Like Deribit, a day of decay can never exceed the option's whole value.
	if o.MarkPriceUSD > 0 && -o.Theta > o.MarkPriceUSD {
		o.Theta = -o.MarkPriceUSD
	}

	// Theoretical value: Black-76 on the forward with zero rate, on the same clock
	// as the Greeks. It reproduces the mark up to Deribit's rounding of price/IV.
	o.TheoreticalPrice, o.PriceDeviationAbs, o.PriceDeviationPct = 0, 0, 0
	if F > 0 && sigma > 0 && o.MarkPrice > 0 {
		o.TheoreticalPrice = compute.Black76(F, K, T, sigma, isCall)
		if o.TheoreticalPrice > 0 {
			o.PriceDeviationAbs = o.MarkPriceUSD - o.TheoreticalPrice
			o.PriceDeviationPct = o.PriceDeviationAbs / o.TheoreticalPrice * 100
		}
	}
	s.markDirtyLocked(o.InstrumentName)
}
