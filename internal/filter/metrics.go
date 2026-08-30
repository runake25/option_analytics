// File: internal/filter/metrics.go
// Shared metric computations for Bates model calibration pipeline
// Compute once, reuse everywhere - no redundancy

package filter

import (
	"crypto-options-analytics/internal/types"
	"math"
)

// OptionMetrics contains all computed metrics for an option
// Computed once during filtering, reused in grouping and preprocessing
type OptionMetrics struct {
	// Prices
	BidPrice       float64
	AskPrice       float64
	MidPrice       float64
	MarkPrice      float64
	IntrinsicValue float64

	// Liquidity
	VolumeUSD       float64
	OpenInterest    float64
	BidAskSpread    float64 // As % of mid
	BidAskSpreadAbs float64 // Absolute

	// Greeks
	Vega  float64
	Gamma float64

	// Moneyness & IV
	Moneyness    float64 // S/K
	MarkIV       float64 // In % (as stored in OptionState)
	DaysToExpiry float64

	// Derived flags
	IsATM bool // Cached ATM status
}

// ComputeMetrics calculates all metrics for an option
// This is the single source of truth for metric computation
func ComputeMetrics(opt *types.OptionState, atmThreshold float64) OptionMetrics {
	metrics := OptionMetrics{
		BidPrice:     opt.BidPrice,
		AskPrice:     opt.AskPrice,
		MarkPrice:    opt.MarkPrice,
		VolumeUSD:    opt.VolumeUSD,
		OpenInterest: opt.OpenInterest,
		Vega:         opt.Vega,
		Gamma:        opt.Gamma,
		MarkIV:       opt.MarkIV,
		DaysToExpiry: opt.DaysToExpiry,
	}

	// Mid price
	if opt.BidPrice > 0 && opt.AskPrice > 0 {
		metrics.MidPrice = (opt.BidPrice + opt.AskPrice) / 2.0

		// Bid-ask spread
		if metrics.MidPrice > 0 {
			metrics.BidAskSpread = (opt.AskPrice - opt.BidPrice) / metrics.MidPrice
			metrics.BidAskSpreadAbs = opt.AskPrice - opt.BidPrice
		}
	}

	// Moneyness (S/K)
	if opt.Strike > 0 {
		metrics.Moneyness = opt.UnderlyingPrice / opt.Strike
	}

	// Intrinsic value
	if opt.OptionType == "call" {
		metrics.IntrinsicValue = math.Max(0, opt.UnderlyingPrice-opt.Strike)
	} else {
		metrics.IntrinsicValue = math.Max(0, opt.Strike-opt.UnderlyingPrice)
	}

	// ATM detection (cached for reuse)
	atmLower := 1.0 - atmThreshold
	atmUpper := 1.0 + atmThreshold
	metrics.IsATM = metrics.Moneyness >= atmLower && metrics.Moneyness <= atmUpper

	return metrics
}

// MoneynessCategory returns the moneyness category for an option
type MoneynessCategory int

const (
	DeepOTM MoneynessCategory = iota
	OTM
	ATM
	ITM
	DeepITM
)

// GetMoneynessCategory categorizes moneyness into buckets
func GetMoneynessCategory(moneyness float64) MoneynessCategory {
	if moneyness < 0.85 {
		return DeepOTM
	} else if moneyness < 0.95 {
		return OTM
	} else if moneyness <= 1.05 {
		return ATM
	} else if moneyness <= 1.15 {
		return ITM
	}
	return DeepITM
}

// IsFinite checks if a float64 is finite (not NaN or Inf)
func IsFinite(x float64) bool {
	return !math.IsNaN(x) && !math.IsInf(x, 0)
}

// ConvertIVToDecimal converts IV from percentage to decimal
// Example: 45.5% -> 0.455
func ConvertIVToDecimal(ivPercent float64) float64 {
	return ivPercent / 100.0
}

// ConvertIVToPercent converts IV from decimal to percentage
// Example: 0.455 -> 45.5%
func ConvertIVToPercent(ivDecimal float64) float64 {
	return ivDecimal * 100.0
}
