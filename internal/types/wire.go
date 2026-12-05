package types

import "math"

// WireOption is the compact option payload sent to browsers over the WebSocket
// (snapshot and batch messages). It carries only the fields the UI reads, with
// the same JSON keys as OptionState so the frontend OptionData type is
// unchanged. REST /api/options and the Redis options:latest hash keep the full
// OptionState.
type WireOption struct {
	InstrumentName  string  `json:"instrument_name"`
	Underlying      string  `json:"underlying"`
	Strike          float64 `json:"strike"`
	Expiration      string  `json:"expiration"`
	DaysToExpiry    float64 `json:"days_to_expiry"`
	OptionType      string  `json:"option_type"`
	MarkPrice       float64 `json:"mark_price"`
	MarkPriceUSD    float64 `json:"mark_price_usd"`
	UnderlyingPrice float64 `json:"underlying_price"`
	MarkIV          float64 `json:"mark_iv"`
	BidPrice        float64 `json:"bid_price"`
	AskPrice        float64 `json:"ask_price"`
	BidSize         float64 `json:"bid_size"`
	AskSize         float64 `json:"ask_size"`
	BidIV           float64 `json:"bid_iv"`
	AskIV           float64 `json:"ask_iv"`
	OpenInterest    float64 `json:"open_interest"`
	VolumeUSD       float64 `json:"volume_usd"`
	Delta           float64 `json:"delta"`
	Gamma           float64 `json:"gamma"`
	Vega            float64 `json:"vega"`
	Theta           float64 `json:"theta"`
	Timestamp       string  `json:"timestamp"`
}

// sig rounds v to n significant digits (no-op for 0, NaN and Inf).
func sig(v float64, n int) float64 {
	if v == 0 || math.IsNaN(v) || math.IsInf(v, 0) {
		return v
	}
	shift := n - 1 - int(math.Floor(math.Log10(math.Abs(v))))
	if shift >= 0 {
		p := math.Pow10(shift)
		return math.Round(v*p) / p
	}
	q := math.Pow10(-shift)
	return math.Round(v/q) * q
}

// ToWire converts a full OptionState to the compact wire form. Values are
// rounded to 5 (IV, Greeks) or 6 (prices, volume) significant digits, well below anything the UI displays.
func (o *OptionState) ToWire() WireOption {
	return WireOption{
		InstrumentName:  o.InstrumentName,
		Underlying:      o.Underlying,
		Strike:          o.Strike,
		Expiration:      o.Expiration,
		DaysToExpiry:    sig(o.DaysToExpiry, 6),
		OptionType:      o.OptionType,
		MarkPrice:       sig(o.MarkPrice, 6),
		MarkPriceUSD:    sig(o.MarkPriceUSD, 6),
		UnderlyingPrice: sig(o.UnderlyingPrice, 6),
		MarkIV:          sig(o.MarkIV, 5),
		BidPrice:        sig(o.BidPrice, 6),
		AskPrice:        sig(o.AskPrice, 6),
		BidSize:         sig(o.BidSize, 6),
		AskSize:         sig(o.AskSize, 6),
		BidIV:           sig(o.BidIV, 5),
		AskIV:           sig(o.AskIV, 5),
		OpenInterest:    o.OpenInterest,
		VolumeUSD:       sig(o.VolumeUSD, 6),
		Delta:           sig(o.Delta, 5),
		Gamma:           sig(o.Gamma, 5),
		Vega:            sig(o.Vega, 5),
		Theta:           sig(o.Theta, 5),
		Timestamp:       o.Timestamp.UTC().Format("2006-01-02T15:04:05Z"),
	}
}

// ToWire converts a slice of options.
func ToWire(in []OptionState) []WireOption {
	out := make([]WireOption, len(in))
	for i := range in {
		out[i] = in[i].ToWire()
	}
	return out
}

// ToWirePtrs converts a slice of option pointers.
func ToWirePtrs(in []*OptionState) []WireOption {
	out := make([]WireOption, len(in))
	for i, o := range in {
		out[i] = o.ToWire()
	}
	return out
}
