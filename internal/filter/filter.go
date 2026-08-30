// File: internal/filter/filter.go
// Production-grade option filtering for Bates model calibration
// Stage 1: Strict filtering - exclude broken/unreliable data

package filter

import (
	"crypto-options-analytics/internal/types"
)

// FilterCriteria defines strict filtering rules for calibration
type FilterCriteria struct {
	// Step 1: Data Quality (exclude broken quotes)
	RequireValidBidAsk    bool
	RequireAboveIntrinsic bool
	RequireFiniteGreeks   bool

	// Step 2: Liquidity & Reliability
	MinVolumeUSD    float64
	MinOpenInterest float64
	MaxBidAskSpread float64
	MinVega         float64

	// Step 3: Time to Expiry Range
	MinDaysToExpiry float64
	MaxDaysToExpiry float64

	// Step 4: Moneyness & IV Range
	MinMoneyness float64
	MaxMoneyness float64
	MinMarkIV    float64
	MaxMarkIV    float64

	// Step 5: Fallback Relaxation
	EnableFallback       bool
	MinDesiredCount      int
	FallbackMaxSpread    float64
	FallbackMinMoneyness float64
	FallbackMaxMoneyness float64
	FallbackMinIV        float64

	// Shared: ATM threshold for metrics
	ATMThreshold float64
}

// DefaultFilterCriteria returns production-grade filtering criteria
func DefaultFilterCriteria() *FilterCriteria {
	return &FilterCriteria{
		// Data Quality
		RequireValidBidAsk:    true,
		RequireAboveIntrinsic: true,
		RequireFiniteGreeks:   true,

		// Liquidity
		MinVolumeUSD:    500.0,
		MinOpenInterest: 1.0,
		MaxBidAskSpread: 0.10,
		MinVega:         0.1,

		// Expiry Range
		MinDaysToExpiry: 6.0,
		MaxDaysToExpiry: 181.0,

		// Moneyness & IV
		MinMoneyness: 0.80,
		MaxMoneyness: 1.20,
		MinMarkIV:    20.0,
		MaxMarkIV:    200.0,

		// Fallback
		EnableFallback:       true,
		MinDesiredCount:      10,
		FallbackMaxSpread:    0.20,
		FallbackMinMoneyness: 0.75,
		FallbackMaxMoneyness: 1.25,
		FallbackMinIV:        10.0,

		// ATM threshold
		ATMThreshold: 0.05, // ±5%
	}
}

// FilterResult contains filtering outcome with diagnostics
type FilterResult struct {
	Passed       bool
	FailedReason string
	Stage        string
	UsedFallback bool
	Metrics      OptionMetrics
}

// FilterStats contains comprehensive filtering statistics
type FilterStats struct {
	Total          int
	Passed         int
	Failed         int
	PassRate       float64
	UsedFallback   bool
	FallbackCount  int
	FailureReasons map[string]int
	StageFailures  map[string]int
}

// Filter applies strict filtering for calibration
// Returns filtered options with pre-computed metrics and statistics
func Filter(options []*types.OptionState, criteria *FilterCriteria) (
	filtered []*types.OptionState,
	stats FilterStats,
) {
	stats.Total = len(options)
	stats.FailureReasons = make(map[string]int)
	stats.StageFailures = make(map[string]int)

	// First pass: strict criteria
	for _, opt := range options {
		result := filterOption(opt, criteria, false)

		if result.Passed {
			filtered = append(filtered, opt)
			stats.Passed++
		} else {
			stats.Failed++
			stats.FailureReasons[result.FailedReason]++
			stats.StageFailures[result.Stage]++
		}
	}

	// Fallback: relax criteria if needed
	if criteria.EnableFallback && len(filtered) < criteria.MinDesiredCount {
		stats.UsedFallback = true
		stats.FallbackCount = 0

		for _, opt := range options {
			// Skip if already passed
			alreadyPassed := false
			for _, f := range filtered {
				if f.InstrumentName == opt.InstrumentName {
					alreadyPassed = true
					break
				}
			}
			if alreadyPassed {
				continue
			}

			result := filterOption(opt, criteria, true)
			if result.Passed {
				filtered = append(filtered, opt)
				stats.FallbackCount++
			}
		}
	}

	if stats.Total > 0 {
		stats.PassRate = float64(stats.Passed) / float64(stats.Total)
	}

	return filtered, stats
}

// filterOption checks a single option against criteria
func filterOption(opt *types.OptionState, criteria *FilterCriteria, useFallback bool) FilterResult {
	// Compute metrics once
	metrics := ComputeMetrics(opt, criteria.ATMThreshold)

	// STEP 1: Data Quality (always strict)
	if criteria.RequireValidBidAsk {
		if opt.BidPrice <= 0 || opt.AskPrice <= 0 {
			return FilterResult{false, "invalid bid/ask", "data_quality", false, metrics}
		}
		if opt.BidPrice > opt.AskPrice {
			return FilterResult{false, "bid > ask", "data_quality", false, metrics}
		}
	}

	if criteria.RequireAboveIntrinsic && opt.MarkPrice < metrics.IntrinsicValue {
		return FilterResult{false, "price < intrinsic", "data_quality", false, metrics}
	}

	if criteria.RequireFiniteGreeks {
		if !IsFinite(opt.Vega) || !IsFinite(opt.Gamma) {
			return FilterResult{false, "non-finite greeks", "data_quality", false, metrics}
		}
		if opt.Vega < 0 || opt.Gamma < 0 {
			return FilterResult{false, "negative greeks", "data_quality", false, metrics}
		}
	}

	// STEP 2: Expiry Range (always strict)
	if metrics.DaysToExpiry < criteria.MinDaysToExpiry {
		return FilterResult{false, "expiry too soon", "expiry_range", false, metrics}
	}
	if metrics.DaysToExpiry > criteria.MaxDaysToExpiry {
		return FilterResult{false, "expiry too far", "expiry_range", false, metrics}
	}

	// STEP 3: Liquidity (can relax)
	minVolume := criteria.MinVolumeUSD
	maxSpread := criteria.MaxBidAskSpread
	if useFallback {
		minVolume = 0
		maxSpread = criteria.FallbackMaxSpread
	}

	if metrics.VolumeUSD < minVolume {
		return FilterResult{false, "insufficient volume", "liquidity", useFallback, metrics}
	}
	if opt.OpenInterest < criteria.MinOpenInterest {
		return FilterResult{false, "insufficient OI", "liquidity", useFallback, metrics}
	}
	if metrics.BidAskSpread > maxSpread {
		return FilterResult{false, "spread too wide", "liquidity", useFallback, metrics}
	}
	if opt.Vega < criteria.MinVega {
		return FilterResult{false, "vega too low", "liquidity", useFallback, metrics}
	}

	// STEP 4: Moneyness (can relax)
	minMoneyness := criteria.MinMoneyness
	maxMoneyness := criteria.MaxMoneyness
	if useFallback {
		minMoneyness = criteria.FallbackMinMoneyness
		maxMoneyness = criteria.FallbackMaxMoneyness
	}

	if metrics.Moneyness < minMoneyness {
		return FilterResult{false, "too far OTM (put)", "moneyness", useFallback, metrics}
	}
	if metrics.Moneyness > maxMoneyness {
		return FilterResult{false, "too far OTM (call)", "moneyness", useFallback, metrics}
	}

	// STEP 5: IV Range (can relax)
	minIV := criteria.MinMarkIV
	maxIV := criteria.MaxMarkIV
	if useFallback {
		minIV = criteria.FallbackMinIV
	}

	if metrics.MarkIV < minIV {
		return FilterResult{false, "IV too low", "iv_range", useFallback, metrics}
	}
	if metrics.MarkIV > maxIV {
		return FilterResult{false, "IV too high", "iv_range", useFallback, metrics}
	}

	return FilterResult{true, "", "passed", useFallback, metrics}
}

// PrintFilterStats prints detailed filtering statistics
func PrintFilterStats(stats FilterStats) {
	println("\n=== Filter Statistics ===")
	println("Total:", stats.Total)
	println("Passed:", stats.Passed, "(", int(stats.PassRate*100), "%)")
	println("Failed:", stats.Failed)

	if stats.UsedFallback {
		println("Fallback: YES (added", stats.FallbackCount, ")")
	}

	if len(stats.StageFailures) > 0 {
		println("\nFailures by stage:")
		for stage, count := range stats.StageFailures {
			println("  ", stage, ":", count)
		}
	}
}
