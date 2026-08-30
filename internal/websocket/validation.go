package websocket

import (
	"fmt"
	"log"
)

// ValidateTickerData validates required fields in ticker data
func ValidateTickerData(data map[string]interface{}) error {
	// Required fields
	requiredFields := []string{
		"instrument_name",
		"mark_price",
		"underlying_price",
		"mark_iv",
	}

	for _, field := range requiredFields {
		if _, exists := data[field]; !exists {
			return fmt.Errorf("missing required field: %s", field)
		}
	}

	// Validate instrument_name is string
	instrumentName, ok := data["instrument_name"].(string)
	if !ok || instrumentName == "" {
		return fmt.Errorf("instrument_name must be non-empty string")
	}

	// Validate numeric fields are actually numbers
	numericFields := []string{"mark_price", "underlying_price", "mark_iv"}
	for _, field := range numericFields {
		val := data[field]
		switch v := val.(type) {
		case float64:
			if v < 0 {
				return fmt.Errorf("%s must be non-negative, got %f", field, v)
			}
		case int, int64:
			// Also accept integers
		default:
			return fmt.Errorf("%s must be a number, got %T", field, val)
		}
	}

	return nil
}

// LogValidationFailure logs validation failures for monitoring
func LogValidationFailure(err error, data map[string]interface{}) {
	instrumentName := "unknown"
	if name, ok := data["instrument_name"].(string); ok {
		instrumentName = name
	}

	log.Printf("[Validation] Failed for %s: %v", instrumentName, err)
}
