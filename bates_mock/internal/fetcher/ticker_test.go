package fetcher

import (
	"testing"
)

func TestFetchTicker(t *testing.T) {
	// Integration test - requires network
	if testing.Short() {
		t.Skip("Skipping integration test")
	}

	// Test with a real BTC option
	ticker, err := FetchTicker("BTC-26DEC25-144000-C")
	if err != nil {
		t.Fatalf("FetchTicker failed: %v", err)
	}

	// Verify structure
	if ticker.InstrumentName == "" {
		t.Error("Expected instrument_name to be non-empty")
	}

	if ticker.UnderlyingPrice <= 0 {
		t.Error("Expected underlying_price > 0")
	}

	// Log results for inspection
	t.Logf("Instrument: %s", ticker.InstrumentName)
	t.Logf("Underlying Price: $%.2f", ticker.UnderlyingPrice)
	t.Logf("Mark Price: %.6f BTC = $%.2f USD", ticker.MarkPrice, ticker.MarkPrice*ticker.UnderlyingPrice)
	t.Logf("Bid: %.6f BTC = $%.2f USD", ticker.BestBidPrice, ticker.BestBidPrice*ticker.UnderlyingPrice)
	t.Logf("Ask: %.6f BTC = $%.2f USD", ticker.BestAskPrice, ticker.BestAskPrice*ticker.UnderlyingPrice)
	t.Logf("Mark IV: %.2f%% = %.4f decimal", ticker.MarkIV, ticker.MarkIV/100.0)
	t.Logf("Bid IV: %.2f%% = %.4f decimal", ticker.BidIV, ticker.BidIV/100.0)
	t.Logf("Ask IV: %.2f%% = %.4f decimal", ticker.AskIV, ticker.AskIV/100.0)
	t.Logf("Delta: %.5f, Vega: %.5f", ticker.Greeks.Delta, ticker.Greeks.Vega)
	t.Logf("Volume: $%.2f", ticker.Stats.VolumeUSD)

	// Verify conversions match ticker_sample.json expectations
	if ticker.MarkIV > 0 {
		decimalIV := ticker.MarkIV / 100.0
		if decimalIV < 0 || decimalIV > 5.0 {
			t.Errorf("Mark IV conversion looks wrong: %.2f%% → %.4f decimal", ticker.MarkIV, decimalIV)
		}
	}
}
