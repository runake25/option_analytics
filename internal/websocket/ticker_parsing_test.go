package websocket

import (
	"testing"

	"github.com/bytedance/sonic"
)

// Helper function to create float64 pointer

func TestTickerDataParsing(t *testing.T) {
	tests := []struct {
		name     string
		json     string
		validate func(*testing.T, *TickerData)
	}{
		{
			name: "all fields present",
			json: `{
				"type": "snapshot",
				"timestamp": 1699564800000,
				"instrument_name": "BTC-25OCT25-106000-C",
				"mark_price": 0.0123,
				"underlying_price": 100000.0,
				"mark_iv": 65.5,
				"best_bid_price": 0.0120,
				"best_ask_price": 0.0126,
				"bid_iv": 64.0,
				"ask_iv": 67.0,
				"open_interest": 1000.0,
				"volume_24h": 50.0,
				"volume_usd": 5000000.0,
				"greeks": {
					"delta": 0.5,
					"gamma": 0.01,
					"vega": 0.02,
					"theta": -0.001,
					"rho": 0.0001
				}
			}`,
			validate: func(t *testing.T, data *TickerData) {
				if data.Type != "snapshot" {
					t.Errorf("Type: got %v, want snapshot", data.Type)
				}
				if data.Timestamp != 1699564800000 {
					t.Errorf("Timestamp: got %v, want 1699564800000", data.Timestamp)
				}
				if data.InstrumentName != "BTC-25OCT25-106000-C" {
					t.Errorf("InstrumentName: got %v, want BTC-25OCT25-106000-C", data.InstrumentName)
				}
				if data.MarkPrice == nil || *data.MarkPrice != 0.0123 {
					t.Errorf("MarkPrice: got %v, want 0.0123", data.MarkPrice)
				}
				if data.UnderlyingPrice == nil || *data.UnderlyingPrice != 100000.0 {
					t.Errorf("UnderlyingPrice: got %v, want 100000.0", data.UnderlyingPrice)
				}
				if data.MarkIV == nil || *data.MarkIV != 65.5 {
					t.Errorf("MarkIV: got %v, want 65.5", data.MarkIV)
				}
				if data.Greeks == nil {
					t.Fatal("Greeks should not be nil")
				}
				if data.Greeks.Delta == nil || *data.Greeks.Delta != 0.5 {
					t.Errorf("Delta: got %v, want 0.5", data.Greeks.Delta)
				}
			},
		},
		{
			name: "missing optional fields",
			json: `{
				"type": "change",
				"timestamp": 1699564800000,
				"instrument_name": "BTC-25OCT25-106000-C",
				"mark_price": 0.0123
			}`,
			validate: func(t *testing.T, data *TickerData) {
				if data.Type != "change" {
					t.Errorf("Type: got %v, want change", data.Type)
				}
				if data.MarkPrice == nil || *data.MarkPrice != 0.0123 {
					t.Errorf("MarkPrice: got %v, want 0.0123", data.MarkPrice)
				}
				// Other fields should be nil
				if data.UnderlyingPrice != nil {
					t.Errorf("UnderlyingPrice should be nil, got %v", *data.UnderlyingPrice)
				}
				if data.MarkIV != nil {
					t.Errorf("MarkIV should be nil, got %v", *data.MarkIV)
				}
				if data.Greeks != nil {
					t.Errorf("Greeks should be nil, got %v", data.Greeks)
				}
			},
		},
		{
			name: "null fields",
			json: `{
				"type": "change",
				"timestamp": 1699564800000,
				"instrument_name": "BTC-25OCT25-106000-C",
				"mark_price": null,
				"underlying_price": 100000.0
			}`,
			validate: func(t *testing.T, data *TickerData) {
				if data.Type != "change" {
					t.Errorf("Type: got %v, want change", data.Type)
				}
				// null should result in nil pointer
				if data.MarkPrice != nil {
					t.Errorf("MarkPrice should be nil for null, got %v", *data.MarkPrice)
				}
				if data.UnderlyingPrice == nil || *data.UnderlyingPrice != 100000.0 {
					t.Errorf("UnderlyingPrice: got %v, want 100000.0", data.UnderlyingPrice)
				}
			},
		},
		{
			name: "volume_usd in stats object",
			json: `{
				"type": "snapshot",
				"timestamp": 1699564800000,
				"instrument_name": "BTC-25OCT25-106000-C",
				"mark_price": 0.0123,
				"stats": {
					"volume_usd": 5000000.0,
					"volume": 50.0
				}
			}`,
			validate: func(t *testing.T, data *TickerData) {
				if data.Stats == nil {
					t.Fatal("Stats should not be nil")
				}
				if data.Stats.VolumeUSD == nil || *data.Stats.VolumeUSD != 5000000.0 {
					t.Errorf("Stats.VolumeUSD: got %v, want 5000000.0", data.Stats.VolumeUSD)
				}
			},
		},
		{
			name: "greeks with partial fields",
			json: `{
				"type": "snapshot",
				"timestamp": 1699564800000,
				"instrument_name": "BTC-25OCT25-106000-C",
				"mark_price": 0.0123,
				"greeks": {
					"delta": 0.5,
					"gamma": null
				}
			}`,
			validate: func(t *testing.T, data *TickerData) {
				if data.Greeks == nil {
					t.Fatal("Greeks should not be nil")
				}
				if data.Greeks.Delta == nil || *data.Greeks.Delta != 0.5 {
					t.Errorf("Delta: got %v, want 0.5", data.Greeks.Delta)
				}
				// Gamma is null, should be nil
				if data.Greeks.Gamma != nil {
					t.Errorf("Gamma should be nil for null, got %v", *data.Greeks.Gamma)
				}
				// Vega not present, should be nil
				if data.Greeks.Vega != nil {
					t.Errorf("Vega should be nil when not present, got %v", *data.Greeks.Vega)
				}
			},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var data TickerData
			err := sonic.Unmarshal([]byte(tt.json), &data)
			if err != nil {
				t.Fatalf("unmarshal failed: %v", err)
			}

			tt.validate(t, &data)
		})
	}
}

// Benchmark to measure parsing performance improvement
func BenchmarkTickerDataParsing(b *testing.B) {
	json := []byte(`{
		"type": "snapshot",
		"timestamp": 1699564800000,
		"instrument_name": "BTC-25OCT25-106000-C",
		"mark_price": 0.0123,
		"underlying_price": 100000.0,
		"mark_iv": 65.5,
		"best_bid_price": 0.0120,
		"best_ask_price": 0.0126,
		"bid_iv": 64.0,
		"ask_iv": 67.0,
		"open_interest": 1000.0,
		"volume_24h": 50.0,
		"volume_usd": 5000000.0,
		"greeks": {
			"delta": 0.5,
			"gamma": 0.01,
			"vega": 0.02,
			"theta": -0.001,
			"rho": 0.0001
		}
	}`)

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		var data TickerData
		if err := sonic.Unmarshal(json, &data); err != nil {
			b.Fatal(err)
		}

		// Simulate field access (what handleTickerData does)
		_ = data.MarkPrice
		_ = data.UnderlyingPrice
		_ = data.MarkIV
		_ = data.BestBidPrice
		_ = data.BestAskPrice
		_ = data.Greeks
	}
}

// Benchmark field dereferencing (the deref helper function)
func BenchmarkFieldDereferencing(b *testing.B) {
	deref := func(ptr *float64) float64 {
		if ptr != nil {
			return *ptr
		}
		return 0
	}

	val := 123.456
	ptr := &val

	b.Run("WithValue", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			_ = deref(ptr)
		}
	})

	b.Run("WithNil", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			_ = deref(nil)
		}
	})
}
