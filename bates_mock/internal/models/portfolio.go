/*
CONVERSION RULES FOR DERIBIT TICKER:

1. PRICES IN BTC → USD: Multiply by underlying_price
  - mark_price, best_bid_price, best_ask_price, settlement_price, min_price, max_price

2. IV: PERCENTAGE → DECIMAL: Divide by 100
  - mark_iv, bid_iv, ask_iv
  - Example: 53.25% → 0.5325

3. NO CONVERSION (use as-is):
  - underlying_price (already USD, this is the conversion factor)
  - Greeks (delta, gamma, vega, theta, rho)
  - volume_usd (already in USD, don't multiply again!)
  - Timestamps (convert separately with Unix())

4. VALIDATION RULES:
  - bid_iv = 0.0 means "no bid available" (skip or use mark_iv)
  - ask_iv > 100% means illiquid (consider filtering)
  - delta near 1.0 = deep ITM call (gamma ≈ 0)
*/
package models

import "time"

// OptionData represents a single option with all market data
// ALL PRICES IN USD, ALL IVs IN DECIMAL FORMAT
type OptionData struct {
	InstrumentName string    `json:"instrument_name"`
	Strike         float64   `json:"strike"` // USD
	Expiry         time.Time `json:"expiry"`
	DaysToExpiry   float64   `json:"days_to_expiry"`
	OptionType     string    `json:"option_type"` // "call" or "put"

	// Prices (ALL IN USD - converted from Deribit)
	MarkPrice       float64 `json:"mark_price"`       // USD
	BidPrice        float64 `json:"bid_price"`        // USD
	AskPrice        float64 `json:"ask_price"`        // USD
	UnderlyingPrice float64 `json:"underlying_price"` // USD spot

	// Implied Volatility (DECIMAL format: 0.5152, not 51.52%)
	MarkIV float64 `json:"mark_iv"` // Decimal
	BidIV  float64 `json:"bid_iv"`  // Decimal
	AskIV  float64 `json:"ask_iv"`  // Decimal

	// Greeks (from Deribit)
	Delta float64 `json:"delta"`
	Gamma float64 `json:"gamma"`
	Vega  float64 `json:"vega"`
	Theta float64 `json:"theta"`
	Rho   float64 `json:"rho"`

	// Liquidity metrics
	VolumeUSD    float64 `json:"volume_usd"`
	OpenInterest float64 `json:"open_interest"`
	BidAskSpread float64 `json:"bid_ask_spread"` // Decimal (0.05 = 5%)

	// Calibration weight (1 / spread)
	Weight float64 `json:"weight"`

	// Moneyness for analysis
	Moneyness float64 `json:"moneyness"` // Strike / Spot
}

// Portfolio represents the calibration dataset
type Portfolio struct {
	FetchTime    time.Time    `json:"fetch_time"`
	Underlying   string       `json:"underlying"` // "BTC" or "ETH"
	SpotPrice    float64      `json:"spot_price"` // USD
	VolRegime    string       `json:"vol_regime"` // "low", "medium", "high"
	TotalOptions int          `json:"total_options"`
	Options      []OptionData `json:"options"`
}

// PortfolioFilters defines the selection criteria
type PortfolioFilters struct {
	MoneynessMin float64 // 0.75
	MoneynessMax float64 // 1.35
	DaysMin      float64 // 7
	DaysMax      float64 // 180
	MinVolumeUSD float64 // 10000
	MaxSpreadPct float64 // 5.0 (as percentage, will convert to decimal)
	TargetSize   int     // 80-120 for Heston, 100-150 for Bates
}

// DefaultHestonFilters returns professional-grade filters for Heston calibration
func DefaultHestonFilters() PortfolioFilters {
	return PortfolioFilters{
		MoneynessMin: 0.75,
		MoneynessMax: 1.35,
		DaysMin:      7,
		DaysMax:      180,
		MinVolumeUSD: 10000,
		MaxSpreadPct: 5.0,
		TargetSize:   100, // Target 80-120
	}
}

// DefaultBatesFilters returns filters for Bates calibration (larger portfolio)
func DefaultBatesFilters() PortfolioFilters {
	return PortfolioFilters{
		MoneynessMin: 0.75,
		MoneynessMax: 1.35,
		DaysMin:      7,
		DaysMax:      180,
		MinVolumeUSD: 10000,
		MaxSpreadPct: 5.0,
		TargetSize:   125, // Target 100-150
	}
}
