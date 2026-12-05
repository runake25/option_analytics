package types

import "time"

// OptionState is one option contract as the store holds it and /api/options
// serves it. The WebSocket sends the compact WireOption instead.
type OptionState struct {
	InstrumentName  string  `json:"instrument_name"`
	MarkPrice       float64 `json:"mark_price"` // in units of the underlying
	UnderlyingPrice float64 `json:"underlying_price"`
	MarkIV          float64 `json:"mark_iv"` // percent
	DaysToExpiry    float64 `json:"days_to_expiry"`
	Delta           float64 `json:"delta"`
	Gamma           float64 `json:"gamma"`
	Vega            float64 `json:"vega"`
	Theta           float64 `json:"theta"`
	Rho             float64 `json:"rho"`

	Timestamp      time.Time `json:"timestamp"`
	ExpirationTime time.Time `json:"-"` // parsed once from the instrument name

	BidPrice     float64 `json:"bid_price"`
	AskPrice     float64 `json:"ask_price"`
	BidIV        float64 `json:"bid_iv"`
	AskIV        float64 `json:"ask_iv"`
	MarkPriceUSD float64 `json:"mark_price_usd"`
	VolumeUSD    float64 `json:"volume_usd,omitempty"`

	Strike     float64 `json:"strike"`
	Underlying string  `json:"underlying"`  // "BTC"
	OptionType string  `json:"option_type"` // "call" or "put"
	Expiration string  `json:"expiration"`  // "4OCT25"

	// Open interest in contracts, from the Deribit ticker and book summary.
	OpenInterest float64 `json:"open_interest"`

	// Best bid/ask size in contracts; 0 when that side of the book is empty.
	BidSize float64 `json:"bid_size"`
	AskSize float64 `json:"ask_size"`
}
