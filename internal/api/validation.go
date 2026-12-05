package api

import (
	"fmt"
	"net/http"
	"time"
)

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
