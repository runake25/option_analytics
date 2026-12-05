package state

import (
	"context"
	"encoding/json"
	"math"
	"os"
	"testing"
	"time"

	"crypto-options-analytics/internal/compute"
	"crypto-options-analytics/internal/deribit"
	"crypto-options-analytics/internal/types"
)

const (
	callName = "ETH-20NOV26-1750-C"
	putName  = "ETH-20NOV26-1900-P"
)

var t0 = time.Date(2026, 11, 17, 4, 46, 9, 0, time.UTC)

func newTestStore() *Store {
	s := New()
	s.now = func() time.Time { return t0 }
	s.SetUniverse([]string{callName, putName})
	return s
}

func book() []deribit.BookSummary {
	return []deribit.BookSummary{
		{InstrumentName: callName, BidPrice: 0.0505, AskPrice: 0.055, MarkPrice: 0.0527, MarkIV: 67.22,
			OpenInterest: 1234, VolumeUSD: 6864.74, UnderlyingPrice: 1831.35,
			CreationTimestamp: t0.UnixMilli()},
		{InstrumentName: "ETH-20NOV26-9999-C", UnderlyingPrice: 1831.35},
	}
}

func TestBookSummaryPopulatesDerivedFields(t *testing.T) {
	s := newTestStore()
	s.ApplyBookSummary(book())

	opts, _ := s.GetOptions(context.Background(), "", "")
	if len(opts) != 1 {
		t.Fatalf("want only the priced, tracked option; got %d", len(opts))
	}
	o := opts[0]
	if o.OpenInterest != 1234 || o.VolumeUSD != 6864.74 {
		t.Errorf("OI/volume not applied: %+v", o)
	}
	if math.Abs(o.Delta-0.77653) > 0.001 {
		t.Errorf("delta %.5f, want ~0.77653", o.Delta)
	}
	if o.BidIV <= 0 || o.AskIV <= o.BidIV {
		t.Errorf("bid/ask IV not solved: bid %.2f ask %.2f", o.BidIV, o.AskIV)
	}
	if math.Abs(o.MarkPriceUSD-0.0527*1831.35) > 1e-9 {
		t.Errorf("mark USD %v", o.MarkPriceUSD)
	}
}

func TestUniverseAndExpiryRemoval(t *testing.T) {
	s := newTestStore()
	s.ApplyBookSummary(book())
	s.Drain()

	s.SetUniverse([]string{callName})
	if c := s.Drain(); len(c.Removed) != 1 || c.Removed[0] != putName {
		t.Errorf("removed %v, want [%s]", c.Removed, putName)
	}

	s.now = func() time.Time { return time.Date(2026, 11, 20, 8, 0, 0, 0, time.UTC) }
	s.PruneExpired()
	if c := s.Drain(); len(c.Removed) != 1 {
		t.Errorf("expired option not pruned: %v", c.Removed)
	}
	if tracked, _, _ := s.Stats(); tracked != 0 {
		t.Errorf("tracked %d after expiry", tracked)
	}
}

func TestSeedKeepsMetadataAndYieldsToLiveData(t *testing.T) {
	s := newTestStore()
	n := s.Seed([]types.OptionState{
		{InstrumentName: callName, MarkPrice: 0.05, MarkIV: 60, UnderlyingPrice: 1800, Timestamp: t0},
		{InstrumentName: "BTC-25DEC26-100000-C", MarkPrice: 0.1},
		{InstrumentName: "BTC-1NOV26-100000-C", MarkPrice: 0.1}, // already expired
	})
	if n != 2 {
		t.Fatalf("seeded %d, want 2 (expired instrument skipped)", n)
	}
	s.SetUniverse([]string{callName, putName})
	if tracked, _, _ := s.Stats(); tracked != 2 {
		t.Fatalf("SetUniverse should drop seeded instruments outside the universe; tracked=%d", tracked)
	}
	opts, _ := s.GetOptions(context.Background(), "ETH", "call")
	if len(opts) != 1 || opts[0].Strike != 1750 || opts[0].ExpirationTime.IsZero() {
		t.Fatalf("seeded option lost metadata: %+v", opts)
	}
	s.ApplyBookSummary(book())
	opts, _ = s.GetOptions(context.Background(), "ETH", "call")
	if opts[0].MarkPrice != 0.0527 {
		t.Errorf("live data did not replace seed: %v", opts[0].MarkPrice)
	}
}

func TestThetaCappedAtOptionValue(t *testing.T) {
	s := newTestStore()
	rows := book()
	// Deep OTM, three days out: Black-76 theta exceeds the premium.
	rows[0].InstrumentName, rows[0].MarkPrice, rows[0].MarkIV = putName, 0.000142, 68
	s.SetUniverse([]string{putName})
	s.ApplyBookSummary(rows[:1])
	opts, _ := s.GetOptions(context.Background(), "", "")
	if len(opts) != 1 {
		t.Fatal("option missing")
	}
	if o := opts[0]; o.Theta < -o.MarkPriceUSD-1e-12 {
		t.Errorf("theta %.4f exceeds premium %.4f", o.Theta, o.MarkPriceUSD)
	}
}

func TestTheoreticalMatchesMarkAtZeroRate(t *testing.T) {
	s := newTestStore()
	s.ApplyBookSummary(book())
	opts, _ := s.GetOptions(context.Background(), "", "")
	o := opts[0]
	// Theo is Black-76 on the forward from the mark IV, so it reproduces the mark up to
	// Deribit's rounding of mark price (4 dp) and IV (2 dp).
	if math.Abs(o.PriceDeviationPct) > 1 {
		t.Errorf("theo %.4f vs mark %.4f: deviation %.3f%%", o.TheoreticalPrice, o.MarkPriceUSD, o.PriceDeviationPct)
	}
}

func TestQuoteIVHiddenWhenVegaVanishes(t *testing.T) {
	s := New()
	now := time.Date(2026, 11, 20, 5, 0, 0, 0, time.UTC) // 3h before the 20NOV26 expiry
	s.now = func() time.Time { return now }
	s.SetUniverse([]string{"ETH-20NOV26-1500-C"})
	s.ApplyBookSummary([]deribit.BookSummary{{
		InstrumentName: "ETH-20NOV26-1500-C", BidPrice: 0.18, AskPrice: 0.19, MarkPrice: 0.1813, MarkIV: 90,
		UnderlyingPrice: 1832, CreationTimestamp: now.UnixMilli(),
	}})
	opts, _ := s.GetOptions(context.Background(), "", "")
	if opts[0].BidIV != 0 || opts[0].AskIV != 0 {
		t.Errorf("deep ITM, 3h to expiry: bid/ask IV should be hidden, got %.1f/%.1f", opts[0].BidIV, opts[0].AskIV)
	}
}

// loadTicker reads a ticker payload captured from Deribit's ticker.{inst}.100ms channel.
func loadTicker(t *testing.T, file string) *Ticker {
	t.Helper()
	raw, err := os.ReadFile("testdata/" + file)
	if err != nil {
		t.Fatal(err)
	}
	var tk Ticker
	if err := json.Unmarshal(raw, &tk); err != nil {
		t.Fatal(err)
	}
	return &tk
}

func tickerStore(t *testing.T, tk *Ticker) *Store {
	t.Helper()
	s := New()
	s.now = func() time.Time { return time.UnixMilli(tk.Timestamp) }
	s.SetUniverse([]string{tk.InstrumentName})
	return s
}

func TestApplyTickerPublishesQuotesSizesAndForwardConsistentIV(t *testing.T) {
	tk := loadTicker(t, "ticker_eth_two_sided.json")
	s := tickerStore(t, tk)
	s.ApplyTicker(tk)

	c := s.Drain()
	if len(c.Options) != 1 {
		t.Fatalf("drain returned %d options, want 1", len(c.Options))
	}
	o := c.Options[0]
	if o.BidPrice != tk.BestBidPrice || o.AskPrice != tk.BestAskPrice || o.BidSize != tk.BestBidAmount || o.AskSize != tk.BestAskAmount {
		t.Errorf("quotes %v/%v sizes %v/%v, want ticker %v/%v %v/%v",
			o.BidPrice, o.AskPrice, o.BidSize, o.AskSize, tk.BestBidPrice, tk.BestAskPrice, tk.BestBidAmount, tk.BestAskAmount)
	}
	if o.UnderlyingPrice != tk.UnderlyingPrice || o.MarkPrice != tk.MarkPrice || o.MarkIV != tk.MarkIV {
		t.Errorf("mark/IV/forward not applied: %+v", o)
	}
	if o.OpenInterest != tk.OpenInterest || o.VolumeUSD != tk.Stats.VolumeUSD || o.VolumeUSD == 0 {
		t.Errorf("OI/volume not applied: oi %v vol %v", o.OpenInterest, o.VolumeUSD)
	}
	if !o.Timestamp.Equal(time.UnixMilli(tk.Timestamp)) {
		t.Errorf("timestamp %v, want exchange time %v", o.Timestamp, time.UnixMilli(tk.Timestamp))
	}
	if !(o.BidIV > 0 && o.BidIV < o.MarkIV && o.MarkIV < o.AskIV) {
		t.Fatalf("want 0 < bid IV < mark IV < ask IV, got %.2f < %.2f < %.2f", o.BidIV, o.MarkIV, o.AskIV)
	}
	// Re-pricing the solved IVs on the ticker's own forward must return the quotes.
	T := o.DaysToExpiry / 365
	for _, q := range []struct {
		name      string
		iv, price float64
	}{{"bid", o.BidIV, o.BidPrice}, {"ask", o.AskIV, o.AskPrice}} {
		if got := compute.Black76(tk.UnderlyingPrice, o.Strike, T, q.iv/100, false) / tk.UnderlyingPrice; math.Abs(got-q.price) > 1e-6 {
			t.Errorf("%s IV %.3f reprices to %.6f, quote is %.6f", q.name, q.iv, got, q.price)
		}
	}
	if c2 := s.Drain(); !c2.Empty() {
		t.Errorf("second drain should be empty: %+v", c2)
	}
}

func TestApplyTickerEmptyBidSideHasZeroSizeAndNoIV(t *testing.T) {
	tk := loadTicker(t, "ticker_eth_no_bid.json")
	if tk.BestBidPrice != 0 || tk.BestAskPrice == 0 {
		t.Fatalf("fixture should have an empty bid and a live ask: %+v", tk)
	}
	s := tickerStore(t, tk)
	s.ApplyTicker(tk)

	o := s.Drain().Options[0]
	if o.BidPrice != 0 || o.BidSize != 0 || o.BidIV != 0 {
		t.Errorf("empty bid side: price %v size %v iv %v, want all 0", o.BidPrice, o.BidSize, o.BidIV)
	}
	if o.AskPrice != tk.BestAskPrice || o.AskSize != tk.BestAskAmount || o.AskSize == 0 {
		t.Errorf("ask side %v x %v, want %v x %v", o.AskPrice, o.AskSize, tk.BestAskPrice, tk.BestAskAmount)
	}
}

func TestApplyTickerReplacesQuotesAndRepricesOnNewForward(t *testing.T) {
	tk := loadTicker(t, "ticker_btc_call.json")
	s := tickerStore(t, tk)
	s.ApplyTicker(tk)
	s.Drain()

	next := *tk
	next.Timestamp += 100
	next.UnderlyingPrice = tk.UnderlyingPrice * 1.01
	next.BestBidPrice, next.BestBidAmount = 0.0006, 3
	next.BestAskPrice, next.BestAskAmount = 0.0017, 0
	s.ApplyTicker(&next)

	c := s.Drain()
	if len(c.Options) != 1 {
		t.Fatalf("drain returned %d options, want 1", len(c.Options))
	}
	o := c.Options[0]
	if o.BidPrice != 0.0006 || o.BidSize != 3 || o.AskPrice != 0.0017 || o.AskSize != 0 {
		t.Errorf("quotes were not replaced: %+v", o)
	}
	if o.UnderlyingPrice != next.UnderlyingPrice || math.Abs(o.MarkPriceUSD-next.MarkPrice*next.UnderlyingPrice) > 1e-9 {
		t.Errorf("forward %v / mark USD %v not taken from the new ticker", o.UnderlyingPrice, o.MarkPriceUSD)
	}
}

func TestApplyTickerIgnoresUntrackedAndUnpriced(t *testing.T) {
	tk := loadTicker(t, "ticker_btc_call.json")
	s := tickerStore(t, tk)

	other := *tk
	other.InstrumentName = "BTC-25DEC26-90000-C"
	s.ApplyTicker(&other)
	unpriced := *tk
	unpriced.MarkPrice = 0
	s.ApplyTicker(&unpriced)

	if c := s.Drain(); !c.Empty() {
		t.Fatalf("untracked or unpriced tickers produced changes: %+v", c)
	}
	if _, priced, last := s.Stats(); priced != 0 || !last.IsZero() {
		t.Errorf("priced %d, lastData %v: ignored tickers must not count as data", priced, last)
	}
}

func loadQuote(t *testing.T, file string) *Quote {
	t.Helper()
	raw, err := os.ReadFile("testdata/" + file)
	if err != nil {
		t.Fatal(err)
	}
	var q Quote
	if err := json.Unmarshal(raw, &q); err != nil {
		t.Fatal(err)
	}
	return &q
}

func option(t *testing.T, s *Store) types.OptionState {
	t.Helper()
	opts, _ := s.GetOptions(context.Background(), "", "")
	if len(opts) != 1 {
		t.Fatalf("want 1 priced option, got %d", len(opts))
	}
	return *opts[0]
}

func TestApplyQuoteUpdatesQuotesSizesAndIV(t *testing.T) {
	tk := loadTicker(t, "ticker_eth_two_sided.json")
	s := tickerStore(t, tk)
	s.ApplyTicker(tk)
	s.Drain()

	q := &Quote{InstrumentName: tk.InstrumentName, Timestamp: tk.Timestamp + 40,
		BestBidPrice: tk.BestBidPrice + 0.002, BestBidAmount: 11, BestAskPrice: tk.BestAskPrice, BestAskAmount: 0}
	before := option(t, s)
	s.ApplyQuote(q)

	c := s.Drain()
	if len(c.Options) != 1 {
		t.Fatalf("a quote should publish the option: %d changes", len(c.Options))
	}
	o := c.Options[0]
	if o.BidPrice != q.BestBidPrice || o.BidSize != 11 || o.AskSize != 0 {
		t.Errorf("quote not applied: %v x %v / %v x %v", o.BidPrice, o.BidSize, o.AskPrice, o.AskSize)
	}
	if o.BidIV <= before.BidIV {
		t.Errorf("bid IV %.3f should rise with a higher bid (was %.3f)", o.BidIV, before.BidIV)
	}
	if o.MarkPrice != before.MarkPrice || o.UnderlyingPrice != before.UnderlyingPrice || o.Delta != before.Delta {
		t.Errorf("a quote must not touch mark, forward or Greeks")
	}
}

func TestEmptyQuoteSideZeroesSizeAndIV(t *testing.T) {
	q := loadQuote(t, "quote_eth_6000c_no_bid.json")
	tk := loadTicker(t, "ticker_eth_no_bid.json")
	if q.InstrumentName != tk.InstrumentName {
		t.Fatalf("fixtures disagree: %s vs %s", q.InstrumentName, tk.InstrumentName)
	}
	s := tickerStore(t, tk)
	tk.BestBidPrice, tk.BestBidAmount = 0.0001, 5 // the ticker still shows a bid
	s.ApplyTicker(tk)
	s.ApplyQuote(q) // the newer quote says the bid is gone

	o := option(t, s)
	if o.BidPrice != 0 || o.BidSize != 0 || o.BidIV != 0 {
		t.Errorf("empty bid: price %v size %v iv %v, want 0", o.BidPrice, o.BidSize, o.BidIV)
	}
	if o.AskPrice != q.BestAskPrice || o.AskSize != q.BestAskAmount {
		t.Errorf("ask %v x %v, want %v x %v", o.AskPrice, o.AskSize, q.BestAskPrice, q.BestAskAmount)
	}
}

// Newest exchange time wins, whichever source delivers it and whenever it arrives.
func TestQuotesFollowExchangeTimeNotArrivalOrder(t *testing.T) {
	q := loadQuote(t, "quote_eth_6000c_no_bid.json")
	tk := loadTicker(t, "ticker_eth_no_bid.json")
	s := tickerStore(t, tk)

	// A newer quote lands first.
	s.ApplyQuote(q)

	// A ticker stamped earlier than that quote arrives afterwards with other quotes.
	old := *tk
	old.Timestamp = q.Timestamp - 500
	old.MarkPrice, old.UnderlyingPrice = 0.0009, tk.UnderlyingPrice+7
	old.BestAskPrice, old.BestAskAmount = 0.0099, 1
	s.ApplyTicker(&old)
	o := option(t, s)
	if o.AskPrice != q.BestAskPrice || o.AskSize != q.BestAskAmount {
		t.Fatalf("older ticker overwrote the newer quote: ask %v x %v, want %v x %v", o.AskPrice, o.AskSize, q.BestAskPrice, q.BestAskAmount)
	}
	if o.MarkPrice != 0.0009 || o.UnderlyingPrice != old.UnderlyingPrice {
		t.Errorf("the older ticker's mark and forward must still apply: mark %v forward %v", o.MarkPrice, o.UnderlyingPrice)
	}

	// An older quote after the newer one is ignored.
	stale := *q
	stale.Timestamp, stale.BestAskPrice = q.Timestamp-1, 0.0555
	s.ApplyQuote(&stale)
	if o := option(t, s); o.AskPrice != q.BestAskPrice {
		t.Fatalf("stale quote applied: ask %v", o.AskPrice)
	}

	// A ticker newer than the quote replaces it; an equal timestamp also applies.
	fresh := *tk
	fresh.Timestamp = q.Timestamp + 1
	fresh.BestAskPrice, fresh.BestAskAmount = 0.0011, 3
	s.ApplyTicker(&fresh)
	if o := option(t, s); o.AskPrice != 0.0011 || o.AskSize != 3 {
		t.Fatalf("newer ticker did not replace the quote: %v x %v", o.AskPrice, o.AskSize)
	}
	tie := *q
	tie.Timestamp = fresh.Timestamp
	tie.BestAskPrice, tie.BestAskAmount = 0.0012, 4
	s.ApplyQuote(&tie)
	if o := option(t, s); o.AskPrice != 0.0012 || o.AskSize != 4 {
		t.Fatalf("a quote at the same exchange time should apply: %v x %v", o.AskPrice, o.AskSize)
	}
}

func TestQuoteIVReSolvedWhenAnOlderTickerMovesTheForward(t *testing.T) {
	tk := loadTicker(t, "ticker_eth_two_sided.json")
	s := tickerStore(t, tk)
	s.ApplyTicker(tk)
	s.ApplyQuote(&Quote{InstrumentName: tk.InstrumentName, Timestamp: tk.Timestamp + 100,
		BestBidPrice: tk.BestBidPrice, BestBidAmount: 2, BestAskPrice: tk.BestAskPrice, BestAskAmount: 2})
	before := option(t, s)

	older := *tk
	older.Timestamp -= 10
	older.UnderlyingPrice = tk.UnderlyingPrice * 1.02
	s.ApplyTicker(&older)

	after := option(t, s)
	if after.BidSize != 2 || after.BidPrice != tk.BestBidPrice {
		t.Fatalf("quote changed: %+v", after)
	}
	if after.BidIV == before.BidIV {
		t.Errorf("bid IV did not move with the new forward (%.3f)", after.BidIV)
	}
}
