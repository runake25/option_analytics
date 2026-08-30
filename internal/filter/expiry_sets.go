// File: internal/filter/expiry_sets.go
// Groups filtered options by expiry for per-expiry calibration
// Stage 2: Grouping with diagnostics

package filter

import (
	"crypto-options-analytics/internal/types"
	"fmt"
	"sort"
)

// ExpirySet represents options grouped by expiry
type ExpirySet struct {
	// Expiry Information
	Expiry     string
	ExpiryDays float64

	// Options Data
	Options []*types.OptionState

	// Counts
	TotalOptions int
	Calls        int
	Puts         int
	NumATM       int

	// Quality Indicators
	FallbackUsed bool
	HasWarning   bool
	WarningMsg   string
	ATMRatio     float64

	// Statistics
	GlobalStats FilterStats

	// Volume
	TotalVolumeUSD float64
	AvgVolumeUSD   float64
	MinVolumeUSD   float64
	MaxVolumeUSD   float64

	// Moneyness Distribution
	DeepOTM int
	OTM     int
	ATM     int
	ITM     int
	DeepITM int
}

// ExpirySetConfig configures expiry set preparation
type ExpirySetConfig struct {
	MinOptionsWarning int
	RequireBothTypes  bool
	MinCallsPerSet    int
	MinPutsPerSet     int
}

// DefaultExpirySetConfig returns production defaults
func DefaultExpirySetConfig() ExpirySetConfig {
	return ExpirySetConfig{
		MinOptionsWarning: 10,
		RequireBothTypes:  true,
		MinCallsPerSet:    3,
		MinPutsPerSet:     3,
	}
}

// GroupByExpiry groups filtered options by expiry
// Uses pre-computed metrics from filtering stage
func GroupByExpiry(
	filtered []*types.OptionState,
	globalStats FilterStats,
	config ExpirySetConfig,
	atmThreshold float64,
) []ExpirySet {
	// Group by expiry
	buckets := make(map[string]*ExpirySet)

	for _, opt := range filtered {
		expiry := opt.Expiration

		// Get or create bucket
		bucket, exists := buckets[expiry]
		if !exists {
			bucket = &ExpirySet{
				Expiry:       expiry,
				ExpiryDays:   opt.DaysToExpiry,
				Options:      []*types.OptionState{},
				GlobalStats:  globalStats,
				FallbackUsed: globalStats.UsedFallback,
				MinVolumeUSD: 1e9,
			}
			buckets[expiry] = bucket
		}

		// Add option
		bucket.Options = append(bucket.Options, opt)
		bucket.TotalOptions++

		// Count by type
		if opt.OptionType == "call" {
			bucket.Calls++
		} else {
			bucket.Puts++
		}

		// Compute metrics (reuse shared function)
		metrics := ComputeMetrics(opt, atmThreshold)

		// ATM count (use cached flag)
		if metrics.IsATM {
			bucket.NumATM++
		}

		// Moneyness distribution
		category := GetMoneynessCategory(metrics.Moneyness)
		switch category {
		case DeepOTM:
			bucket.DeepOTM++
		case OTM:
			bucket.OTM++
		case ATM:
			bucket.ATM++
		case ITM:
			bucket.ITM++
		case DeepITM:
			bucket.DeepITM++
		}

		// Volume stats
		bucket.TotalVolumeUSD += opt.VolumeUSD
		if opt.VolumeUSD < bucket.MinVolumeUSD {
			bucket.MinVolumeUSD = opt.VolumeUSD
		}
		if opt.VolumeUSD > bucket.MaxVolumeUSD {
			bucket.MaxVolumeUSD = opt.VolumeUSD
		}
	}

	// Compute per-bucket statistics and warnings
	for _, bucket := range buckets {
		if bucket.TotalOptions > 0 {
			bucket.AvgVolumeUSD = bucket.TotalVolumeUSD / float64(bucket.TotalOptions)
			bucket.ATMRatio = float64(bucket.NumATM) / float64(bucket.TotalOptions)
		}

		// Quality checks
		if bucket.TotalOptions < config.MinOptionsWarning {
			bucket.HasWarning = true
			bucket.WarningMsg = fmt.Sprintf("Low option count: %d (min: %d)", bucket.TotalOptions, config.MinOptionsWarning)
		}

		if config.RequireBothTypes {
			if bucket.Calls < config.MinCallsPerSet {
				bucket.HasWarning = true
				bucket.WarningMsg = fmt.Sprintf("Insufficient calls: %d (min: %d)", bucket.Calls, config.MinCallsPerSet)
			}
			if bucket.Puts < config.MinPutsPerSet {
				bucket.HasWarning = true
				bucket.WarningMsg = fmt.Sprintf("Insufficient puts: %d (min: %d)", bucket.Puts, config.MinPutsPerSet)
			}
		}

		if bucket.NumATM == 0 {
			bucket.HasWarning = true
			bucket.WarningMsg = "No ATM options"
		}
	}

	// Convert to sorted slice
	sets := make([]ExpirySet, 0, len(buckets))
	for _, bucket := range buckets {
		sets = append(sets, *bucket)
	}

	sort.Slice(sets, func(i, j int) bool {
		return sets[i].ExpiryDays < sets[j].ExpiryDays
	})

	return sets
}

// PrintExpirySetsSummary prints summary table
func PrintExpirySetsSummary(sets []ExpirySet) {
	if len(sets) == 0 {
		fmt.Println("No expiry sets available")
		return
	}

	fmt.Println("\n=== Expiry Sets Summary ===")
	fmt.Printf("Total expiries: %d\n", len(sets))

	totalOptions := 0
	totalCalls := 0
	totalPuts := 0
	totalATM := 0
	setsWithWarnings := 0

	for _, set := range sets {
		totalOptions += set.TotalOptions
		totalCalls += set.Calls
		totalPuts += set.Puts
		totalATM += set.NumATM
		if set.HasWarning {
			setsWithWarnings++
		}
	}

	fmt.Printf("Total options: %d (Calls: %d, Puts: %d, ATM: %d)\n", totalOptions, totalCalls, totalPuts, totalATM)
	if setsWithWarnings > 0 {
		fmt.Printf("⚠️  Sets with warnings: %d\n", setsWithWarnings)
	}

	fmt.Println("\n┌────────────┬──────┬───────┬───────┬───────┬─────────┬──────────┬──────────┐")
	fmt.Println("│   Expiry   │ Days │ Total │ Calls │  Puts │   ATM   │  Volume  │  Status  │")
	fmt.Println("├────────────┼──────┼───────┼───────┼───────┼─────────┼──────────┼──────────┤")

	for _, set := range sets {
		status := "✓ OK"
		if set.HasWarning {
			status = "⚠ WARN"
		}

		fmt.Printf("│ %-10s │ %4.0f │ %5d │ %5d │ %5d │ %3d/%3.0f%% │ $%7.0fk │ %-8s │\n",
			set.Expiry,
			set.ExpiryDays,
			set.TotalOptions,
			set.Calls,
			set.Puts,
			set.NumATM,
			set.ATMRatio*100,
			set.TotalVolumeUSD/1000,
			status,
		)
	}

	fmt.Println("└────────────┴──────┴───────┴───────┴───────┴─────────┴──────────┴──────────┘")

	if setsWithWarnings > 0 {
		fmt.Println("\n⚠️  Warnings:")
		for _, set := range sets {
			if set.HasWarning {
				fmt.Printf("  %s (%.0fd): %s\n", set.Expiry, set.ExpiryDays, set.WarningMsg)
			}
		}
	}
}

// GetExpirySetByExpiry finds a set by expiry date
func GetExpirySetByExpiry(sets []ExpirySet, expiry string) *ExpirySet {
	for i := range sets {
		if sets[i].Expiry == expiry {
			return &sets[i]
		}
	}
	return nil
}

// FilterExpirySets returns only sets meeting quality criteria
func FilterExpirySets(sets []ExpirySet, minOptions int, requireNoWarnings bool) []ExpirySet {
	filtered := make([]ExpirySet, 0)

	for _, set := range sets {
		if set.TotalOptions < minOptions {
			continue
		}
		if requireNoWarnings && set.HasWarning {
			continue
		}
		filtered = append(filtered, set)
	}

	return filtered
}
