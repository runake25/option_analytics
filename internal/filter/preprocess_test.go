// File: internal/filter/preprocess_test.go
// Tests for calibration data preprocessing

package filter

import (
	"context"
	"crypto-options-analytics/internal/types"
	"fmt"
	"math"
	"testing"
	"time"
)

func TestPreprocessRealData(t *testing.T) {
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

	// Filter and group
	criteria := DefaultFilterCriteria()
	filtered, stats := Filter(options, criteria)

	setConfig := DefaultExpirySetConfig()
	sets := GroupByExpiry(filtered, stats, setConfig, criteria.ATMThreshold)

	t.Logf("Created %d expiry sets", len(sets))

	if len(sets) == 0 {
		t.Fatal("No sets available")
	}

	// Preprocess each set
	weightConfig := DefaultWeightConfig()

	t.Log("\n=== Preprocessing Calibration Data ===")

	for i, set := range sets {
		data, err := Preprocess(set, weightConfig, criteria.ATMThreshold)
		if err != nil {
			t.Logf("⚠️  Set %d (%s): %v", i+1, set.Expiry, err)
			continue
		}

		warnings, err := ValidateCalibrationData(data)
		if err != nil {
			t.Errorf("Invalid data for %s: %v", set.Expiry, err)
			continue
		}

		if len(warnings) > 0 {
			t.Logf("  ⚠️  Warnings for %s:", set.Expiry)
			for _, w := range warnings {
				t.Logf("      - %s", w)
			}
		}

		t.Logf("\nSet %d: %s", i+1, set.Expiry)
		t.Logf("  Points: %d (C:%d, P:%d)", data.NumPoints, data.NumCalls, data.NumPuts)
		t.Logf("  Weights: sum=%.6f", data.TotalWeight)

		if math.Abs(data.TotalWeight-1.0) > 0.001 {
			t.Errorf("Weights not normalized: %.6f", data.TotalWeight)
		}

		// Verify IVs are in decimal
		for j, iv := range data.MarketIVs {
			if iv > 5.0 {
				t.Errorf("IV not decimal at %d: %.2f", j, iv)
			}
		}
	}
}

func TestWeightingSchemes(t *testing.T) {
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

	setConfig := DefaultExpirySetConfig()
	sets := GroupByExpiry(filtered, stats, setConfig, criteria.ATMThreshold)

	if len(sets) == 0 {
		t.Fatal("No sets available")
	}

	// Find good set
	var targetSet *ExpirySet
	for i := range sets {
		if sets[i].TotalOptions >= 15 {
			targetSet = &sets[i]
			break
		}
	}

	if targetSet == nil {
		t.Skip("No set with ≥15 options")
	}

	t.Logf("\nTesting weighting on %s (%d opts)", targetSet.Expiry, targetSet.TotalOptions)

	schemes := []struct {
		name   string
		scheme WeightingScheme
	}{
		{"Vega", WeightVega},
		{"Volume", WeightVolume},
		{"Combined", WeightCombined},
		{"Equal", WeightEqual},
	}

	for _, s := range schemes {
		config := DefaultWeightConfig()
		config.Scheme = s.scheme

		data, err := Preprocess(*targetSet, config, DefaultFilterCriteria().ATMThreshold)
		if err != nil {
			t.Errorf("%s failed: %v", s.name, err)
			continue
		}

		t.Logf("\n%s:", s.name)
		t.Logf("  Points: %d", data.NumPoints)
		t.Logf("  Weight sum: %.6f", data.TotalWeight)
		t.Logf("  Range: %.6f - %.6f", data.MinWeight, data.MaxWeight)
	}
}

func BenchmarkPreprocess(b *testing.B) {
	set := generateSyntheticSet(100)
	config := DefaultWeightConfig()
	atmThreshold := 0.05

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_, _ = Preprocess(set, config, atmThreshold)
	}
}

func generateSyntheticSet(numOptions int) ExpirySet {
	options := make([]*types.OptionState, numOptions)
	spotPrice := 100000.0

	for i := 0; i < numOptions; i++ {
		moneyness := 0.8 + float64(i)/float64(numOptions)*0.4
		strike := spotPrice / moneyness

		optType := "call"
		if i%2 == 0 {
			optType = "put"
		}

		options[i] = &types.OptionState{
			InstrumentName:  fmt.Sprintf("BTC-TEST-%d", i),
			Strike:          strike,
			OptionType:      optType,
			UnderlyingPrice: spotPrice,
			MarkIV:          50.0 + float64(i%20),
			Vega:            1.0 + float64(i%10)*0.5,
			VolumeUSD:       1000.0 + float64(i)*100,
			DaysToExpiry:    30.0,
		}
	}

	return ExpirySet{
		Expiry:       "TEST",
		ExpiryDays:   30.0,
		Options:      options,
		TotalOptions: numOptions,
	}
}
