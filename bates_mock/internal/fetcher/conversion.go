package fetcher

// CRITICAL: Unit Conversion Functions
// Deribit returns prices in BTC/ETH units and IVs as percentages
// We MUST convert to USD and decimal format for all internal calculations

// ConvertToUSD converts a Deribit price (in BTC/ETH) to USD
//
// Example:
//
//	deribitPrice = 0.0225 BTC
//	underlyingPrice = 107847.76 USD/BTC
//	result = 0.0225 * 107847.76 = $2,426.57
//
// IMPORTANT: Always use underlying_price from the ticker, not index_price
func ConvertToUSD(deribitPrice float64, underlyingPrice float64) float64 {
	return deribitPrice * underlyingPrice
}

// ConvertIVToDecimal converts Deribit IV (percentage) to decimal format
//
// Example:
//
//	deribitIV = 51.52 (meaning 51.52%)
//	result = 51.52 / 100.0 = 0.5152
//
// IMPORTANT: All modeling uses decimal format (0.5152), never percentage
// Only convert back to percentage for display/reporting
func ConvertIVToDecimal(deribitIV float64) float64 {
	return deribitIV / 100.0
}

// ConvertIVToPercent converts decimal IV back to percentage for display
//
// Example:
//
//	decimalIV = 0.5152
//	result = 0.5152 * 100.0 = 51.52%
//
// Use this ONLY for API responses and UI display
func ConvertIVToPercent(decimalIV float64) float64 {
	return decimalIV * 100.0
}

// ComputeSpread calculates bid-ask spread as percentage
// Returns spread as decimal (0.02 = 2%)
func ComputeSpread(bidPrice, askPrice float64) float64 {
	if bidPrice <= 0 || askPrice <= 0 {
		return 1.0 // Default to worst case if no data
	}
	mid := (bidPrice + askPrice) / 2.0
	if mid == 0 {
		return 1.0
	}
	return (askPrice - bidPrice) / mid
}
