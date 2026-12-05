package api

import (
	"bytes"
	"math"
	"net/http"
	"time"

	"github.com/bytedance/sonic"
)

// Allowed bucket intervals (whitelist for SQL safety)
var AllowedBucketIntervals = map[string]string{
	"15m": "30 seconds",
	"1h":  "1 minute",
	"4h":  "5 minutes",
	"24h": "15 minutes", // must match historySources (option_15min)
	"7d":  "1 hour",
}

// EstimateDataPoints calculates expected number of data points for preallocation
func EstimateDataPoints(start, end time.Time, bucketInterval string) int {
	duration := end.Sub(start)

	// Estimate points based on bucket interval
	var pointsPerHour int
	switch bucketInterval {
	case "30 seconds":
		pointsPerHour = 120
	case "1 minute":
		pointsPerHour = 60
	case "5 minutes":
		pointsPerHour = 12
	case "10 minutes":
		pointsPerHour = 6
	case "1 hour":
		pointsPerHour = 1
	default:
		pointsPerHour = 12 // Conservative default
	}

	hours := int(duration.Hours())
	estimated := hours * pointsPerHour

	// Add 10% buffer and cap at reasonable maximum
	estimated = int(float64(estimated) * 1.1)
	if estimated > 10000 {
		estimated = 10000
	}
	if estimated < 100 {
		estimated = 100
	}

	return estimated
}

// WriteJSONError writes {"error": msg} with a JSON content type. Use it instead of http.Error, which
// forces text/plain, and never put a driver error or raw caller input in a hand-built string.
func WriteJSONError(w http.ResponseWriter, status int, msg string) {
	body, _ := sonic.Marshal(map[string]string{"error": msg})
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	w.Write(body)
}

func finiteOrZero(p *float64) float64 {
	if p == nil || math.IsNaN(*p) || math.IsInf(*p, 0) {
		return 0
	}
	return *p
}

func finiteOrNil(p *float64) *float64 {
	if p == nil || math.IsNaN(*p) || math.IsInf(*p, 0) {
		return nil
	}
	return p
}

// WriteJSONResponse safely encodes JSON to buffer before sending
// This prevents "headers already sent" errors
func WriteJSONResponse(w http.ResponseWriter, statusCode int, data interface{}) error {
	var buf bytes.Buffer
	if err := sonic.ConfigDefault.NewEncoder(&buf).Encode(data); err != nil {
		WriteJSONError(w, http.StatusInternalServerError, "failed to encode response")
		return err
	}

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(statusCode)
	w.Write(buf.Bytes())
	return nil
}

// TruncationMetadata adds headers and response fields for truncated results
type TruncationMetadata struct {
	Truncated bool `json:"truncated,omitempty"`
	MaxRows   int  `json:"max_rows,omitempty"`
}

// AddTruncationHeaders adds headers if results were truncated
func AddTruncationHeaders(w http.ResponseWriter, dataLen, maxRows int) bool {
	if dataLen >= maxRows {
		w.Header().Set("X-Result-Truncated", "true")
		w.Header().Set("X-Max-Rows", string(rune(maxRows)))
		return true
	}
	return false
}
