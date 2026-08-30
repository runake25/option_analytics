package pricing

import (
	"bates_mock/internal/fetcher"
	"bates_mock/internal/models"
	"math"
	"testing"
)

func TestSelectN(t *testing.T) {
	tests := []struct {
		days     float64
		expected int
	}{
		{1, 128},  // Very short: high accuracy
		{5, 128},  // Short: high accuracy
		{7, 64},   // Standard
		{30, 64},  // Standard
		{90, 64},  // Standard
		{180, 64}, // Standard
	}

	for _, tt := range tests {
		result := SelectN(tt.days)
		if result != tt.expected {
			t.Errorf("SelectN(%.0f) = %d, want %d", tt.days, result, tt.expected)
		}
	}
}

func TestCOSPricerCallWithRealData(t *testing.T) {
	// Integration test - requires network
	if testing.Short() {
		t.Skip("Skipping integration test")
	}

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

	// Use real market data from the option
	params := &models.HestonParameters{
		V0:    selected.MarkIV * selected.MarkIV,
		Theta: selected.MarkIV * selected.MarkIV,
		Kappa: 2.0,
		Sigma: 0.5,
		Rho:   -0.7,
	}

	T := selected.DaysToExpiry / 365.25
	r := 0.0

	modelPrice := pricer.PriceCall(selected.Strike, portfolio.SpotPrice, T, r, params)

	t.Logf("Real ATM Call: Instrument=%s, Spot=%.2f, Strike=%.2f, Days=%.1f, Market Mark=%.2f (IV=%.4f)",
		selected.InstrumentName, portfolio.SpotPrice, selected.Strike, selected.DaysToExpiry, selected.MarkPrice, selected.MarkIV)
	t.Logf("Model Price: %.2f (diff from market: %.2f, error: %.1f%%)",
		modelPrice, modelPrice-selected.MarkPrice, (modelPrice-selected.MarkPrice)/selected.MarkPrice*100)

	if modelPrice <= 0 {
		t.Errorf("Model call price should be positive, got %.2f", modelPrice)
	}

	errorPct := math.Abs((modelPrice - selected.MarkPrice) / selected.MarkPrice * 100)
	if errorPct > 100 {
		t.Logf("Warning: Large pricing error: %.1f%% (expected <100%% with default params)", errorPct)
	}
}

func TestCOSPricerMultiStrike(t *testing.T) {
	// Integration test - requires network
	if testing.Short() {
		t.Skip("Skipping integration test")
	}

	filters := models.DefaultHestonFilters()
	portfolio, err := fetcher.BuildPortfolio("BTC", filters)
	if err != nil {
		t.Fatalf("Failed to fetch real portfolio: %v", err)
	}

	// Find ATM option to get market IV
	var atmOption models.OptionData
	found := false
	minDiff := math.MaxFloat64
	for _, opt := range portfolio.Options {
		diff := math.Abs(opt.Moneyness - 1.0)
		if diff < minDiff && opt.OptionType == "call" && opt.DaysToExpiry > 20 && opt.DaysToExpiry < 40 {
			minDiff = diff
			atmOption = opt
			found = true
		}
	}
	if !found {
		t.Skip("No suitable ATM call found in real data")
	}

	pricer := NewCOSPricer()

	// Use real market IV from ATM option
	params := &models.HestonParameters{
		V0:    atmOption.MarkIV * atmOption.MarkIV,
		Theta: atmOption.MarkIV * atmOption.MarkIV,
		Kappa: 2.0,
		Sigma: 0.5,
		Rho:   -0.7,
	}

	spot := portfolio.SpotPrice
	T := atmOption.DaysToExpiry / 365.25
	r := 0.0

	// Use real strikes from portfolio
	strikes := []float64{}
	for _, opt := range portfolio.Options {
		if opt.OptionType == "call" && math.Abs(opt.DaysToExpiry-atmOption.DaysToExpiry) < 5 {
			strikes = append(strikes, opt.Strike)
			if len(strikes) >= 5 {
				break
			}
		}
	}

	if len(strikes) < 3 {
		t.Skip("Not enough strikes found")
	}

	prices := pricer.PriceMultiStrike(strikes, spot, T, r, "call", params)

	if len(prices) != len(strikes) {
		t.Errorf("Expected %d prices, got %d", len(strikes), len(prices))
	}

	t.Logf("Multi-strike pricing (Spot=$%.2f, IV=%.1f%%, Days=%.1f):", spot, atmOption.MarkIV*100, atmOption.DaysToExpiry)
	for i, strike := range strikes {
		moneyness := strike / spot
		t.Logf("  K=$%.0f (M=%.3f): $%.2f", strike, moneyness, prices[i])
	}
}

func TestPutCallParity(t *testing.T) {
	// Integration test - requires network
	if testing.Short() {
		t.Skip("Skipping integration test")
	}

	filters := models.DefaultHestonFilters()
	portfolio, err := fetcher.BuildPortfolio("BTC", filters)
	if err != nil {
		t.Fatalf("Failed to fetch real portfolio: %v", err)
	}

	// Find ATM option
	var atmOption models.OptionData
	found := false
	minDiff := math.MaxFloat64
	for _, opt := range portfolio.Options {
		diff := math.Abs(opt.Moneyness - 1.0)
		if diff < minDiff && opt.OptionType == "call" && opt.DaysToExpiry > 20 && opt.DaysToExpiry < 40 {
			minDiff = diff
			atmOption = opt
			found = true
		}
	}
	if !found {
		t.Skip("No suitable ATM call found in real data")
	}

	pricer := NewCOSPricer()

	// Use real market IV
	params := &models.HestonParameters{
		V0:    atmOption.MarkIV * atmOption.MarkIV,
		Theta: atmOption.MarkIV * atmOption.MarkIV,
		Kappa: 2.0,
		Sigma: 0.5,
		Rho:   -0.7,
	}

	spot := portfolio.SpotPrice
	strike := atmOption.Strike
	T := atmOption.DaysToExpiry / 365.25
	r := 0.0

	callPrice := pricer.PriceCall(strike, spot, T, r, params)
	putPrice := pricer.PricePut(strike, spot, T, r, params)

	// Put-call parity: C - P = S - K*e^(-rT)
	leftSide := callPrice - putPrice
	rightSide := spot - strike*math.Exp(-r*T)

	diff := math.Abs(leftSide - rightSide)
	tolerance := 1.0 // $1 tolerance

	if diff > tolerance {
		t.Errorf("Put-call parity violated: C-P = %.2f, S-K*e^(-rT) = %.2f, diff = %.2f",
			leftSide, rightSide, diff)
	}

	t.Logf("Put-call parity (Spot=$%.2f, Strike=$%.2f): C-P = %.2f, S-K*e^(-rT) = %.2f, diff = %.4f",
		spot, strike, leftSide, rightSide, diff)
}
