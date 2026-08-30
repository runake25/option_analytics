// File: internal/filter/expiry_sets_test.go
// Tests for expiry set grouping

package filter

import (
	"context"
	"testing"
	"time"
)

func TestGroupByExpiryRealData(t *testing.T) {
	if testing.Short() {
		t.Skip("Skipping integration test")
	}

	t.Setenv("INTEGRATION_TEST_RUN", time.Now().String())

	optionCache, err := getTestCache()
	if err != nil {
		t.Fatalf("Failed to get cache: %v", err)
	}

	ctx := context.Background()
	options, err := optionCache.GetOptions(ctx, "BTC", "")
	if err != nil {
		t.Fatalf("Failed to fetch options: %v", err)
	}

	if len(options) == 0 {
		t.Fatal("No options in cache")
	}

	t.Logf("Grouping %d BTC options by expiry", len(options))

	// Filter first
	criteria := DefaultFilterCriteria()
	filtered, stats := Filter(options, criteria)

	t.Logf("Filtered: %d → %d (%.1f%%)", stats.Total, stats.Passed, stats.PassRate*100)

	// Group by expiry
	config := DefaultExpirySetConfig()
	sets := GroupByExpiry(filtered, stats, config, criteria.ATMThreshold)

	PrintExpirySetsSummary(sets)

	if len(sets) == 0 {
		t.Error("No expiry sets created")
		return
	}

	t.Logf("\n=== Created %d expiry sets ===", len(sets))

	for i, set := range sets {
		t.Logf("Set %d: %s (%.1f days) - %d options", i+1, set.Expiry, set.ExpiryDays, set.TotalOptions)
		if set.HasWarning {
			t.Logf("  ⚠️  %s", set.WarningMsg)
		}
	}
}

func TestExpirySetQuality(t *testing.T) {
	if testing.Short() {
		t.Skip("Skipping integration test")
	}

	t.Setenv("INTEGRATION_TEST_RUN", time.Now().String())

	optionCache, err := getTestCache()
	if err != nil {
		t.Fatalf("Failed to get cache: %v", err)
	}

	ctx := context.Background()
	options, err := optionCache.GetOptions(ctx, "BTC", "")
	if err != nil {
		t.Fatalf("Failed to fetch options: %v", err)
	}

	criteria := DefaultFilterCriteria()
	filtered, stats := Filter(options, criteria)

	config := DefaultExpirySetConfig()
	sets := GroupByExpiry(filtered, stats, config, criteria.ATMThreshold)

	t.Logf("Total sets: %d", len(sets))

	highQuality := FilterExpirySets(sets, 15, true)
	t.Logf("High quality (≥15 opts, no warnings): %d", len(highQuality))

	mediumQuality := FilterExpirySets(sets, 10, false)
	t.Logf("Medium quality (≥10 opts): %d", len(mediumQuality))

	for _, set := range highQuality {
		if set.TotalOptions < 15 {
			t.Errorf("High quality set %s has only %d options", set.Expiry, set.TotalOptions)
		}
		if set.HasWarning {
			t.Errorf("High quality set %s has warnings", set.Expiry)
		}
	}
}
