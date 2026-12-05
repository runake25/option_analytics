package state

import (
	"context"
	"math"
	"testing"
	"time"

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
