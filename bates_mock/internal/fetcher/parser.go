package fetcher

import (
	"fmt"
	"strconv"
	"strings"
	"time"
)

// ParseInstrumentName extracts components from Deribit instrument name
// Format: BTC-31DEC25-100000-C -> underlying, strike, expiration, type
// Copied from main project's parser for consistency
func ParseInstrumentNameSimple(name string) (underlying string, strike float64, expiration string, optionType string, err error) {
	// Split by dash: ["BTC", "31DEC25", "100000", "C"]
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

// ParseExpirationTime parses Deribit expiration format "31DEC25" to time.Time
// Options expire at 08:00 UTC
func ParseExpirationTime(expiration string) (time.Time, error) {
	// Deribit format: "31DEC25" = December 31, 2025 at 08:00 UTC
	layout := "2Jan06"
	t, err := time.Parse(layout, expiration)
	if err != nil {
		return time.Time{}, fmt.Errorf("failed to parse expiration %q: %w", expiration, err)
	}
	// Options expire at 08:00 UTC
	return time.Date(t.Year(), t.Month(), t.Day(), 8, 0, 0, 0, time.UTC), nil
}
