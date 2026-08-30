package fetcher

import (
	"testing"
)

func TestFetchBookSummary(t *testing.T) {
	// This is an integration test - requires network access
	// Skip in CI/CD environments
	if testing.Short() {
		t.Skip("Skipping integration test")
	}

	items, err := FetchBookSummary("BTC")
	if err != nil {
		t.Fatalf("FetchBookSummary failed: %v", err)
	}

	if len(items) == 0 {
		t.Fatal("Expected at least one option, got zero")
	}

	// Verify structure
	first := items[0]
	if first.InstrumentName == "" {
		t.Error("Expected instrument_name to be non-empty")
	}

	t.Logf("Fetched %d BTC options", len(items))
	t.Logf("First option: %s, Volume: $%.2f", first.InstrumentName, first.VolumeUSD)
}

func TestFilterByVolume(t *testing.T) {
	items := []BookSummaryItem{
		{InstrumentName: "BTC-1", VolumeUSD: 5000},
		{InstrumentName: "BTC-2", VolumeUSD: 15000},
		{InstrumentName: "BTC-3", VolumeUSD: 500},
	}

	filtered := FilterByVolume(items, 10000)

	if len(filtered) != 1 {
		t.Errorf("Expected 1 item, got %d", len(filtered))
	}

	if filtered[0].InstrumentName != "BTC-2" {
		t.Errorf("Expected BTC-2, got %s", filtered[0].InstrumentName)
	}
}
