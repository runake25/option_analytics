package fetcher

import (
	"testing"
	"time"
)

func TestParseInstrumentNameSimple(t *testing.T) {
	tests := []struct {
		name           string
		instrumentName string
		wantUnderlying string
		wantStrike     float64
		wantExpiration string
		wantType       string
		wantErr        bool
	}{
		{
			name:           "BTC call",
			instrumentName: "BTC-31DEC25-100000-C",
			wantUnderlying: "BTC",
			wantStrike:     100000,
			wantExpiration: "31DEC25",
			wantType:       "call",
			wantErr:        false,
		},
		{
			name:           "ETH put",
			instrumentName: "ETH-14NOV25-3900-P",
			wantUnderlying: "ETH",
			wantStrike:     3900,
			wantExpiration: "14NOV25",
			wantType:       "put",
			wantErr:        false,
		},
		{
			name:           "Invalid format",
			instrumentName: "BTC-100000-C",
			wantErr:        true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			underlying, strike, expiration, optionType, err := ParseInstrumentNameSimple(tt.instrumentName)

			if (err != nil) != tt.wantErr {
				t.Errorf("ParseInstrumentNameSimple() error = %v, wantErr %v", err, tt.wantErr)
				return
			}

			if err != nil {
				return // Expected error
			}

			if underlying != tt.wantUnderlying {
				t.Errorf("underlying = %v, want %v", underlying, tt.wantUnderlying)
			}
			if strike != tt.wantStrike {
				t.Errorf("strike = %v, want %v", strike, tt.wantStrike)
			}
			if expiration != tt.wantExpiration {
				t.Errorf("expiration = %v, want %v", expiration, tt.wantExpiration)
			}
			if optionType != tt.wantType {
				t.Errorf("optionType = %v, want %v", optionType, tt.wantType)
			}
		})
	}
}

func TestParseExpirationTime(t *testing.T) {
	tests := []struct {
		name       string
		expiration string
		wantYear   int
		wantMonth  time.Month
		wantDay    int
		wantHour   int
		wantErr    bool
	}{
		{
			name:       "December 2025",
			expiration: "31DEC25",
			wantYear:   2025,
			wantMonth:  time.December,
			wantDay:    31,
			wantHour:   8, // 08:00 UTC
			wantErr:    false,
		},
		{
			name:       "November 2025",
			expiration: "14NOV25",
			wantYear:   2025,
			wantMonth:  time.November,
			wantDay:    14,
			wantHour:   8,
			wantErr:    false,
		},
		{
			name:       "Invalid format",
			expiration: "INVALID",
			wantErr:    true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			result, err := ParseExpirationTime(tt.expiration)

			if (err != nil) != tt.wantErr {
				t.Errorf("ParseExpirationTime() error = %v, wantErr %v", err, tt.wantErr)
				return
			}

			if err != nil {
				return // Expected error
			}

			if result.Year() != tt.wantYear {
				t.Errorf("year = %v, want %v", result.Year(), tt.wantYear)
			}
			if result.Month() != tt.wantMonth {
				t.Errorf("month = %v, want %v", result.Month(), tt.wantMonth)
			}
			if result.Day() != tt.wantDay {
				t.Errorf("day = %v, want %v", result.Day(), tt.wantDay)
			}
			if result.Hour() != tt.wantHour {
				t.Errorf("hour = %v, want %v (options expire at 08:00 UTC)", result.Hour(), tt.wantHour)
			}
		})
	}
}
