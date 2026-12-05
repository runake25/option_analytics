package parser

import (
	"sync"
	"testing"
	"time"
)

func TestGetParsedInstrument(t *testing.T) {
	// Clear cache before test
	instrumentCache = sync.Map{}

	tests := []struct {
		name           string
		instrumentName string
		wantUnderlying string
		wantStrike     float64
		wantExpiration string
		wantOptionType string
		wantErr        bool
	}{
		{
			name:           "BTC call option",
			instrumentName: "BTC-25OCT25-106000-C",
			wantUnderlying: "BTC",
			wantStrike:     106000,
			wantExpiration: "25OCT25",
			wantOptionType: "call",
			wantErr:        false,
		},
		{
			name:           "BTC put option",
			instrumentName: "BTC-25OCT25-106000-P",
			wantUnderlying: "BTC",
			wantStrike:     106000,
			wantExpiration: "25OCT25",
			wantOptionType: "put",
			wantErr:        false,
		},
		{
			name:           "ETH call option",
			instrumentName: "ETH-25OCT25-4000-C",
			wantUnderlying: "ETH",
			wantStrike:     4000,
			wantExpiration: "25OCT25",
			wantOptionType: "call",
			wantErr:        false,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := GetParsedInstrument(tt.instrumentName)
			if (err != nil) != tt.wantErr {
				t.Errorf("GetParsedInstrument() error = %v, wantErr %v", err, tt.wantErr)
				return
			}
			if err != nil {
				return
			}

			if got.Underlying != tt.wantUnderlying {
				t.Errorf("Underlying = %v, want %v", got.Underlying, tt.wantUnderlying)
			}
			if got.Strike != tt.wantStrike {
				t.Errorf("Strike = %v, want %v", got.Strike, tt.wantStrike)
			}
			if got.Expiration != tt.wantExpiration {
				t.Errorf("Expiration = %v, want %v", got.Expiration, tt.wantExpiration)
			}
			if got.OptionType != tt.wantOptionType {
				t.Errorf("OptionType = %v, want %v", got.OptionType, tt.wantOptionType)
			}
			if got.ExpirationTime.IsZero() {
				t.Error("ExpirationTime should not be zero")
			}
		})
	}
}

func TestGetParsedInstrumentCaching(t *testing.T) {
	// Clear cache before test
	instrumentCache = sync.Map{}

	instrumentName := "BTC-25OCT25-106000-C"

	// First call - should parse and cache
	first, err := GetParsedInstrument(instrumentName)
	if err != nil {
		t.Fatalf("First call failed: %v", err)
	}

	// Second call - should return cached value
	second, err := GetParsedInstrument(instrumentName)
	if err != nil {
		t.Fatalf("Second call failed: %v", err)
	}

	// Should be the same pointer (cached)
	if first != second {
		t.Error("Expected cached value to be the same pointer")
	}
}

func TestPrePopulateCache(t *testing.T) {
	// Clear cache before test
	instrumentCache = sync.Map{}

	instruments := []string{
		"BTC-25OCT25-106000-C",
		"BTC-25OCT25-106000-P",
		"ETH-25OCT25-4000-C",
		"ETH-25OCT25-4000-P",
	}

	err := PrePopulateCache(instruments)
	if err != nil {
		t.Fatalf("PrePopulateCache failed: %v", err)
	}

	// Verify all instruments are cached
	for _, inst := range instruments {
		parsed, err := GetParsedInstrument(inst)
		if err != nil {
			t.Errorf("Failed to get cached instrument %s: %v", inst, err)
		}
		if parsed == nil {
			t.Errorf("Cached instrument %s is nil", inst)
		}
	}
}

func TestConcurrentAccess(t *testing.T) {
	// Clear cache before test
	instrumentCache = sync.Map{}

	instruments := []string{
		"BTC-25OCT25-106000-C",
		"BTC-25OCT25-107000-C",
		"BTC-25OCT25-108000-C",
	}

	// Pre-populate cache
	if err := PrePopulateCache(instruments); err != nil {
		t.Fatal(err)
	}

	// Simulate concurrent reads (like real workload)
	const numGoroutines = 100
	const lookupsPerGoroutine = 1000

	var wg sync.WaitGroup
	wg.Add(numGoroutines)

	for i := 0; i < numGoroutines; i++ {
		go func(id int) {
			defer wg.Done()
			for j := 0; j < lookupsPerGoroutine; j++ {
				inst := instruments[j%len(instruments)]
				_, err := GetParsedInstrument(inst)
				if err != nil {
					t.Errorf("Goroutine %d: lookup failed: %v", id, err)
				}
			}
		}(i)
	}

	wg.Wait()
}

func TestExpirationTimeParsing(t *testing.T) {
	tests := []struct {
		expiration string
		wantYear   int
		wantMonth  time.Month
		wantDay    int
		wantHour   int
	}{
		{"25OCT25", 2025, time.October, 25, 8},
		{"1JAN26", 2026, time.January, 1, 8},
		{"31DEC25", 2025, time.December, 31, 8},
	}

	for _, tt := range tests {
		t.Run(tt.expiration, func(t *testing.T) {
			got, err := parseExpirationTime(tt.expiration)
			if err != nil {
				t.Fatalf("parseExpirationTime(%q): %v", tt.expiration, err)
			}
			if got.Year() != tt.wantYear {
				t.Errorf("Year = %v, want %v", got.Year(), tt.wantYear)
			}
			if got.Month() != tt.wantMonth {
				t.Errorf("Month = %v, want %v", got.Month(), tt.wantMonth)
			}
			if got.Day() != tt.wantDay {
				t.Errorf("Day = %v, want %v", got.Day(), tt.wantDay)
			}
			if got.Hour() != tt.wantHour {
				t.Errorf("Hour = %v, want %v (options expire at 08:00 UTC)", got.Hour(), tt.wantHour)
			}
		})
	}
}
