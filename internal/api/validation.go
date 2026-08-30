package api

import (
	"fmt"
	"net/http"
	"strconv"
	"time"
)

// ValidateUnderlying checks if underlying is BTC or ETH
func ValidateUnderlying(underlying string) error {
	if underlying != "BTC" && underlying != "ETH" {
		return fmt.Errorf("invalid underlying: must be BTC or ETH, got %s", underlying)
	}
	return nil
}

// ValidateTimeRange validates start and end times
func ValidateTimeRange(startTime, endTime string) (time.Time, time.Time, error) {
	if startTime == "" || endTime == "" {
		return time.Time{}, time.Time{}, fmt.Errorf("start_time and end_time are required")
	}

	start, err := time.Parse(time.RFC3339, startTime)
	if err != nil {
		return time.Time{}, time.Time{}, fmt.Errorf("invalid start_time format: must be RFC3339, got %s", startTime)
	}

	end, err := time.Parse(time.RFC3339, endTime)
	if err != nil {
		return time.Time{}, time.Time{}, fmt.Errorf("invalid end_time format: must be RFC3339, got %s", endTime)
	}

	if !start.Before(end) {
		return time.Time{}, time.Time{}, fmt.Errorf("start_time must be before end_time")
	}

	// Prevent excessive time ranges (max 90 days)
	if end.Sub(start) > 90*24*time.Hour {
		return time.Time{}, time.Time{}, fmt.Errorf("time range too large: maximum 90 days")
	}

	return start, end, nil
}

// ValidateStrikeRange validates strike price range
func ValidateStrikeRange(minStr, maxStr string) (float64, float64, error) {
	if minStr == "" && maxStr == "" {
		return 0, 0, nil // Optional parameters
	}

	var min, max float64
	var err error

	if minStr != "" {
		min, err = strconv.ParseFloat(minStr, 64)
		if err != nil || min < 0 {
			return 0, 0, fmt.Errorf("invalid strike_min: must be positive number")
		}
	}

	if maxStr != "" {
		max, err = strconv.ParseFloat(maxStr, 64)
		if err != nil || max < 0 {
			return 0, 0, fmt.Errorf("invalid strike_max: must be positive number")
		}
	}

	if min > 0 && max > 0 && min >= max {
		return 0, 0, fmt.Errorf("strike_min must be less than strike_max")
	}

	return min, max, nil
}

// ValidateInstrumentName checks if instrument name format is valid
func ValidateInstrumentName(name string) error {
	if name == "" {
		return fmt.Errorf("instrument_name is required")
	}

	// Basic format check: should contain dashes
	// Example: BTC-31DEC25-70000-C
	if len(name) < 10 {
		return fmt.Errorf("invalid instrument_name format: too short")
	}

	return nil
}

// WriteValidationError writes a 400 error response with validation message
func WriteValidationError(w http.ResponseWriter, err error) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusBadRequest)
	fmt.Fprintf(w, `{"error":"%s"}`, err.Error())
}
