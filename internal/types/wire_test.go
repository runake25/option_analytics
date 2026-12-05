package types

import (
	"encoding/json"
	"testing"
	"time"
)

// Keys the frontend reads from OptionData over the socket (web/src/types.ts).
var uiKeys = []string{
	"instrument_name", "underlying", "strike", "expiration", "days_to_expiry", "option_type",
	"mark_price", "mark_price_usd", "underlying_price", "mark_iv", "bid_price", "ask_price",
	"bid_size", "ask_size", "bid_iv", "ask_iv", "open_interest", "volume_usd", "delta", "gamma", "vega", "theta", "timestamp",
}

func sampleOption() OptionState {
	return OptionState{
		InstrumentName: "BTC-28NOV25-100000-C", Underlying: "BTC", Strike: 100000, Expiration: "28NOV25",
		OptionType: "call", DaysToExpiry: 11.234567891234, MarkPrice: 0.0312345678, MarkPriceUSD: 3123.45678901,
		UnderlyingPrice: 98765.4321, MarkIV: 52.123456789, BidPrice: 0.0311, AskPrice: 0.0314, BidIV: 51.9876543, AskIV: 52.4567891,
		BidSize: 12.5, AskSize: 7.25, Delta: 0.4567891234, Gamma: 0.0000123456789, Vega: 123.456789012, Theta: -234.56789012, Rho: 12.3456789,
		TheoreticalPrice: 0.0312111111, PriceDeviationPct: 0.0123456789, PriceDeviationAbs: 0.0000123456,
		VolumeUSD: 1234567.891234, OpenInterest: 1234.5, Timestamp: time.Date(2025, 11, 17, 12, 34, 56, 123456789, time.UTC),
	}
}

// The sample uses full-precision floats, a worst case; real options are smaller.
func TestWireOptionBudgetAndKeys(t *testing.T) {
	o := sampleOption()
	w := o.ToWire()
	b, err := json.Marshal(w)
	if err != nil {
		t.Fatal(err)
	}
	full, _ := json.Marshal(&o)
	t.Logf("full=%d B wire=%d B", len(full), len(b))
	if len(b) >= 500 {
		t.Fatalf("wire option is %d B, budget 500: %s", len(b), b)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	for _, k := range uiKeys {
		if _, ok := m[k]; !ok {
			t.Errorf("wire JSON missing UI key %q", k)
		}
	}
	if len(m) != len(uiKeys) {
		t.Errorf("wire JSON has %d keys, want %d", len(m), len(uiKeys))
	}
}

func TestSigRounding(t *testing.T) {
	cases := []struct{ in, want float64 }{
		{0, 0}, {0.0312345678, 0.0312346}, {98765.4321, 98765.4}, {1234567.891, 1234570}, {-234.56789, -234.568},
	}
	for _, c := range cases {
		if got := sig(c.in, 6); got != c.want {
			t.Errorf("sig(%v)=%v want %v", c.in, got, c.want)
		}
	}
}
