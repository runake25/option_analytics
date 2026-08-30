package pricing

import (
	"bates_mock/internal/fetcher"
	"bates_mock/internal/models"
	"math"
	"math/cmplx"
	"testing"
)

func TestBatesCharacteristicFunction(t *testing.T) {
	params := models.DefaultBatesParameters()
	T := 0.25 // 3 months
	spot := 100000.0
	r := 0.0

	// Test φ(0) = 1 (fundamental property)
	u := complex(0, 0)
	cf := BatesCharacteristicFunction(u, T, params, spot, r)

	if math.Abs(real(cf)-1.0) > 1e-10 || math.Abs(imag(cf)) > 1e-10 {
		t.Errorf("φ(0) should equal 1, got %v", cf)
	}

	// Test that CF is finite for reasonable inputs
	u = complex(0.5, 0.5)
	cf = BatesCharacteristicFunction(u, T, params, spot, r)

	if math.IsNaN(real(cf)) || math.IsNaN(imag(cf)) || math.IsInf(real(cf), 0) || math.IsInf(imag(cf), 0) {
		t.Errorf("CF should be finite, got %v", cf)
	}

	t.Logf("Bates φ(0) = %v", BatesCharacteristicFunction(complex(0, 0), T, params, spot, r))
	t.Logf("Bates φ(0.5+0.5i) = %v", BatesCharacteristicFunction(complex(0.5, 0.5), T, params, spot, r))
}

func TestBatesReducesToHeston(t *testing.T) {
	params := models.DefaultBatesParameters()
	T := 0.25
	spot := 100000.0
	r := 0.0

	// Set Lambda = 0 (no jumps)
	params.Lambda = 0.0

	u := complex(1, 0)

	// Compute Bates CF with Lambda=0
	batesCF := BatesCharacteristicFunction(u, T, params, spot, r)

	// Compute Heston CF
	hestonCF := HestonCharacteristicFunction(u, T, &params.HestonParameters, spot, r)

	// They should be equal
	diff := cmplx.Abs(batesCF - hestonCF)
	if diff > 1e-10 {
		t.Errorf("Bates CF with Lambda=0 should equal Heston CF, diff=%e", diff)
	}

	t.Logf("Bates CF (Lambda=0): %v", batesCF)
	t.Logf("Heston CF: %v", hestonCF)
	t.Logf("Difference: %e", diff)
}

func TestBatesStabilityShortMaturity(t *testing.T) {
	params := models.DefaultBatesParameters()
	spot := 100000.0
	r := 0.0

	// Test very short maturity (1 hour)
	T := 1.0 / (365.25 * 24.0)

	u := complex(1, 0)
	cf := BatesCharacteristicFunctionStable(u, T, params, spot, r)

	if math.IsNaN(real(cf)) || math.IsNaN(imag(cf)) || math.IsInf(real(cf), 0) || math.IsInf(imag(cf), 0) {
		t.Errorf("Stable CF should be finite for short maturity, got %v", cf)
	}

	t.Logf("Bates CF (T=1 hour): %v", cf)
}

func TestReducesToHestonHelper(t *testing.T) {
	tests := []struct {
		name     string
		lambda   float64
		expected bool
	}{
		{"No jumps", 0.0, true},
		{"Tiny jumps", 1e-7, true},
		{"Small jumps", 0.01, false},
		{"Normal jumps", 0.1, false},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			params := models.DefaultBatesParameters()
			params.Lambda = tt.lambda

			result := ReducesToHeston(params)
			if result != tt.expected {
				t.Errorf("ReducesToHeston(Lambda=%.2e) = %v, want %v", tt.lambda, result, tt.expected)
			}
		})
	}
}

func TestBatesParametersValidation(t *testing.T) {
	tests := []struct {
		name     string
		params   *models.BatesParameters
		expected bool
	}{
		{
			name:     "Valid default parameters",
			params:   models.DefaultBatesParameters(),
			expected: true,
		},
		{
			name: "Invalid Lambda too high",
			params: &models.BatesParameters{
				HestonParameters: *models.DefaultHestonParameters(),
				Lambda:           15.0, // Too high
				MuJ:              -0.05,
				SigmaJ:           0.15,
			},
			expected: false,
		},
		{
			name: "Invalid MuJ out of range",
			params: &models.BatesParameters{
				HestonParameters: *models.DefaultHestonParameters(),
				Lambda:           0.1,
				MuJ:              -0.8, // Too negative
				SigmaJ:           0.15,
			},
			expected: false,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			result := tt.params.IsValid()
			if result != tt.expected {
				t.Errorf("IsValid() = %v, want %v", result, tt.expected)
			}
		})
	}
}

func TestCOSPricerBatesWithRealData(t *testing.T) {
	// Import fetcher package at top of file
	filters := models.DefaultHestonFilters()
	portfolio, err := fetcher.BuildPortfolio("BTC", filters)
	if err != nil {
		t.Fatalf("Failed to fetch real portfolio: %v", err)
	}

	// Pick a near-ATM option with ~30 days expiry
	var selected models.OptionData
	found := false
	targetDays := 30.0
	minDiff := math.MaxFloat64
	for _, opt := range portfolio.Options {
		diff := math.Abs(opt.DaysToExpiry - targetDays)
		if diff < minDiff && math.Abs(opt.Moneyness-1.0) < 0.05 && opt.OptionType == "call" {
			minDiff = diff
			selected = opt
			found = true
		}
	}
	if !found {
		t.Skip("No suitable ~30-day ATM call found in real data")
	}

	pricer := NewCOSPricer()

	// Use real market data for Bates parameters
	params := &models.BatesParameters{
		HestonParameters: models.HestonParameters{
			V0:    selected.MarkIV * selected.MarkIV,
			Theta: selected.MarkIV * selected.MarkIV,
			Kappa: 2.0,
			Sigma: 0.5,
			Rho:   -0.7,
		},
		Lambda: 0.1,   // Small jump intensity
		MuJ:    -0.05, // Slightly negative jumps
		SigmaJ: 0.15,  // Jump volatility
	}

	T := selected.DaysToExpiry / 365.25
	r := 0.0

	batesPrice := pricer.PriceCallBates(selected.Strike, portfolio.SpotPrice, T, r, params)

	t.Logf("Real ATM Call with Bates: Instrument=%s, Spot=%.2f, Strike=%.2f, Days=%.1f, Market Mark=%.2f (IV=%.4f)",
		selected.InstrumentName, portfolio.SpotPrice, selected.Strike, selected.DaysToExpiry, selected.MarkPrice, selected.MarkIV)
	t.Logf("Bates Model Price: %.2f (diff from market: %.2f)", batesPrice, batesPrice-selected.MarkPrice)

	if batesPrice <= 0 {
		t.Errorf("Bates call price should be positive, got %.2f", batesPrice)
	}
}
