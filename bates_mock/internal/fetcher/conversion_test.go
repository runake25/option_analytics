package fetcher

import (
	"math"
	"testing"
)

func TestConvertToUSD(t *testing.T) {
	tests := []struct {
		name            string
		deribitPrice    float64
		underlyingPrice float64
		expectedUSD     float64
	}{
		{
			name:            "Example from design doc",
			deribitPrice:    0.0225,
			underlyingPrice: 107847.76,
			expectedUSD:     2426.5746, // 0.0225 * 107847.76
		},
		{
			name:            "Small option price",
			deribitPrice:    0.001,
			underlyingPrice: 100000.0,
			expectedUSD:     100.0,
		},
		{
			name:            "Large option price",
			deribitPrice:    0.5,
			underlyingPrice: 100000.0,
			expectedUSD:     50000.0,
		},
		{
			name:            "ETH option",
			deribitPrice:    0.05,
			underlyingPrice: 3865.03,
			expectedUSD:     193.2515,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			result := ConvertToUSD(tt.deribitPrice, tt.underlyingPrice)

			// Allow small floating point error (0.01 cents)
			if math.Abs(result-tt.expectedUSD) > 0.01 {
				t.Errorf("ConvertToUSD(%f, %f) = %f, want %f",
					tt.deribitPrice, tt.underlyingPrice, result, tt.expectedUSD)
			}
		})
	}
}

func TestConvertIVToDecimal(t *testing.T) {
	tests := []struct {
		name        string
		deribitIV   float64
		expectedDec float64
	}{
		{
			name:        "Example from design doc",
			deribitIV:   51.52,
			expectedDec: 0.5152,
		},
		{
			name:        "Low volatility",
			deribitIV:   20.0,
			expectedDec: 0.20,
		},
		{
			name:        "High volatility",
			deribitIV:   150.0,
			expectedDec: 1.50,
		},
		{
			name:        "Very low volatility",
			deribitIV:   5.5,
			expectedDec: 0.055,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			result := ConvertIVToDecimal(tt.deribitIV)

			// Allow tiny floating point error
			if math.Abs(result-tt.expectedDec) > 1e-10 {
				t.Errorf("ConvertIVToDecimal(%f) = %f, want %f",
					tt.deribitIV, result, tt.expectedDec)
			}
		})
	}
}

func TestConvertIVToPercent(t *testing.T) {
	tests := []struct {
		name            string
		decimalIV       float64
		expectedPercent float64
	}{
		{
			name:            "Example from design doc",
			decimalIV:       0.5152,
			expectedPercent: 51.52,
		},
		{
			name:            "Low volatility",
			decimalIV:       0.20,
			expectedPercent: 20.0,
		},
		{
			name:            "High volatility",
			decimalIV:       1.50,
			expectedPercent: 150.0,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			result := ConvertIVToPercent(tt.decimalIV)

			// Allow tiny floating point error
			if math.Abs(result-tt.expectedPercent) > 1e-10 {
				t.Errorf("ConvertIVToPercent(%f) = %f, want %f",
					tt.decimalIV, result, tt.expectedPercent)
			}
		})
	}
}

// TestRoundTripConversion verifies that converting back and forth preserves values
func TestRoundTripConversion(t *testing.T) {
	originalPercent := 51.52

	// Convert to decimal and back
	decimal := ConvertIVToDecimal(originalPercent)
	backToPercent := ConvertIVToPercent(decimal)

	if math.Abs(backToPercent-originalPercent) > 1e-10 {
		t.Errorf("Round trip failed: %f -> %f -> %f",
			originalPercent, decimal, backToPercent)
	}
}
