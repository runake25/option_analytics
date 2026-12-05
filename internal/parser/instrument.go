package parser

import (
	"fmt"
	"math"
	"strconv"
	"strings"
)

// ParseInstrumentName extracts components from instrument name
// Format: BTC-10OCT25-120000-C -> underlying, strike, expiration, type
// Format: ETH-4OCT25-4500-P -> underlying, strike, expiration, type
// Returns error if the instrument name format is invalid
//
// DEPRECATED: Use GetParsedInstrument() instead for cached lookups (~50ns vs ~2μs)
// This function is only called during cache population, not in hot paths
func ParseInstrumentName(name string) (underlying string, strike float64, expiration string, optionType string, err error) {
	// Split by dash: ["BTC", "10OCT25", "120000", "C"]
	parts := strings.Split(name, "-")
	if len(parts) != 4 {
		return "", 0, "", "", fmt.Errorf("invalid instrument name format: expected 4 parts, got %d in %q", len(parts), name)
	}

	underlying = parts[0]
	expiration = parts[1]

	// Parse strike price
	strike, parseErr := strconv.ParseFloat(parts[2], 64)
	if parseErr != nil {
		return "", 0, "", "", fmt.Errorf("invalid strike price %q in instrument %q: %w", parts[2], name, parseErr)
	}

	// ParseFloat accepts NaN, Inf and 0; none of them is a strike.
	if math.IsNaN(strike) || math.IsInf(strike, 0) || strike <= 0 {
		return "", 0, "", "", fmt.Errorf("invalid strike price %q in instrument %q: must be finite and positive", parts[2], name)
	}

	// Parse option type
	switch parts[3] {
	case "C":
		optionType = "call"
	case "P":
		optionType = "put"
	default:
		return "", 0, "", "", fmt.Errorf("unknown option type %q in instrument %q: expected C or P", parts[3], name)
	}

	return underlying, strike, expiration, optionType, nil
}
