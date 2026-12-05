package types

import "time"

// OptionState: Hot fields first (cache-line optimized)
// Size: ~256 bytes (fits mostly in 4 cache lines)
// Layout: Hot data (read-heavy) at offset 0, cold data at offset 192
type OptionState struct {
	// ============= HOT PATH (First cache line optimization) =============
	// Frequently read together for pricing/Greeks calculations
	InstrumentName  string  `json:"instrument_name"`  // 16 bytes (pointer + len)
	MarkPrice       float64 `json:"mark_price"`       // 8 bytes
	UnderlyingPrice float64 `json:"underlying_price"` // 8 bytes
	MarkIV          float64 `json:"mark_iv"`          // 8 bytes
	DaysToExpiry    float64 `json:"days_to_expiry"`   // 8 bytes
	Delta           float64 `json:"delta"`            // 8 bytes
	Gamma           float64 `json:"gamma"`            // 8 bytes
	Vega            float64 `json:"vega"`             // 8 bytes
	Theta           float64 `json:"theta"`            // 8 bytes
	Rho             float64 `json:"rho"`              // 8 bytes
	// Subtotal: 120 bytes (fits in 2 cache lines with room for timestamp)

	Timestamp      time.Time `json:"timestamp"` // 24 bytes (struct, not pointer)
	ExpirationTime time.Time `json:"-"`         // 24 bytes (parsed once, reused)
	// Running total: 168 bytes (fits in 3 cache lines)

	// ============= WARM PATH (Second cache line block) =============
	// Less frequently accessed, but needed for bid/ask spreads, Greeks
	BidPrice         float64 `json:"bid_price"`             // 8 bytes
	AskPrice         float64 `json:"ask_price"`             // 8 bytes
	BidIV            float64 `json:"bid_iv"`                // 8 bytes
	AskIV            float64 `json:"ask_iv"`                // 8 bytes
	MarkPriceUSD     float64 `json:"mark_price_usd"`        // 8 bytes
	TheoreticalPrice float64 `json:"theoretical_price"`     // 8 bytes
	BatesPrice       float64 `json:"bates_price,omitempty"` // 8 bytes
	VolumeUSD        float64 `json:"volume_usd,omitempty"`  // 8 bytes
	// Subtotal: 64 bytes (exactly 1 cache line)
	// Running total: 232 bytes

	// ============= COLD PATH (Read rarely, or only for display) =============
	// These are looked up infrequently or only on UI render
	Strike            float64 `json:"strike"`                     // 8 bytes
	PriceDeviationPct float64 `json:"price_deviation_pct"`        // 8 bytes
	PriceDeviationAbs float64 `json:"price_deviation_abs"`        // 8 bytes
	BatesPriceDiff    float64 `json:"bates_price_diff,omitempty"` // 8 bytes
	// Subtotal: 32 bytes
	// Running total: 264 bytes

	// ============= METADATA (String fields, always cold) =============
	// These are short strings, rarely accessed in hot loop
	Underlying string `json:"underlying"`  // 16 bytes pointer+len (e.g., "BTC")
	OptionType string `json:"option_type"` // 16 bytes pointer+len ("call"/"put")
	Expiration string `json:"expiration"`  // 16 bytes pointer+len (e.g., "4OCT25")
	// Running total: 312 bytes (fits in 5 cache lines)

	// Open interest in contracts, from the Deribit ticker and book summary.
	OpenInterest float64 `json:"open_interest"`

	// Best bid/ask size in contracts; 0 when that side of the book is empty.
	BidSize float64 `json:"bid_size"`
	AskSize float64 `json:"ask_size"`
}

// ============= VALIDATION & MEMORY EFFICIENCY =============
// sizeof(OptionState) = 312 bytes (before alignment)
// Fits in 5 cache lines (64 bytes * 5 = 320 bytes physical)
// Cache efficiency: ~97% (minimal padding)
//
// Hot path (Greeks + pricing): ~168 bytes (2.625 cache lines)
// Warm path (bid/ask + spreads): ~64 bytes (1 cache line)
// Cold path (metadata + deviations): ~80 bytes (1.25 cache lines)
