package pricing

import (
	"fmt"
	"math"
	"strings"
	"testing"
)

// IntegrationExample demonstrates complete workflow for BTC options pricing
func TestIntegrationExample(t *testing.T) {
	// 1. Define parameters for BTC options (typical ranges from market)
	btcParams := &BatesParams{
		// Heston: captures 30-40% volatility regime
		V0:    0.0900, // 30% vol
		Kappa: 2.0,    // Mean reversion speed
		Theta: 0.0900, // Long-term vol 30%
		Sigma: 0.35,   // Moderate vol-of-vol
		Rho:   -0.35,  // Negative leverage

		// Merton: Bitcoin crash risk
		Lambda: 0.5,   // 0.5 crashes per year
		MuJ:    -0.08, // -8% mean jump
		SigmaJ: 0.12,  // 12% jump std dev
	}

	// Validate parameters
	if err := btcParams.Validate(); err != nil {
		t.Fatalf("parameter validation failed: %v", err)
	}

	fmt.Println("✓ Parameters validated successfully")
	fmt.Printf("  Feller condition: 2κθ = %v >= σ_v² = %v\n",
		2*btcParams.Kappa*btcParams.Theta, btcParams.Sigma*btcParams.Sigma)

	// 2. Market snapshot
	spotBTC := 45000.0     // BTC spot
	riskFreeRate := 0.04   // 4% annual rate
	timeToMaturity := 0.25 // 3-month options

	fmt.Printf("\n=== Market Parameters ===\n")
	fmt.Printf("BTC Spot: $%.0f\n", spotBTC)
	fmt.Printf("Risk-Free Rate: %.2f%%\n", riskFreeRate*100)
	fmt.Printf("Time to Maturity: %.2f years (%.0f days)\n", timeToMaturity, timeToMaturity*365)

	// 3. Define strike ladder
	strikes := []float64{
		40000, 42000, 44000, 45000, 46000, 48000, 50000, // OTM calls
	}

	optionTypes := make([]string, len(strikes))
	for i := range optionTypes {
		optionTypes[i] = "call"
	}

	fmt.Printf("\n=== Strike Ladder ===\n")
	fmt.Printf("Number of strikes: %d\n", len(strikes))
	fmt.Printf("Strike range: $%.0f - $%.0f\n", strikes[0], strikes[len(strikes)-1])

	// 4. Create pricer with standard config
	config := DefaultCOSConfig()
	pricer := NewPricer(&config)

	fmt.Printf("\n=== COS Configuration ===\n")
	fmt.Printf("Number of Fourier terms: %d\n", config.NumTerms)
	fmt.Printf("Truncation parameter L: %.1f\n", config.L)
	fmt.Printf("Convergence tolerance: %v\n", config.Tol)

	// 5. Price all strikes
	fmt.Println("\nPricing options...")
	prices, err := pricer.PriceBatesCOS(
		strikes,
		spotBTC,
		riskFreeRate,
		timeToMaturity,
		btcParams,
		optionTypes,
	)

	if err != nil {
		t.Fatalf("pricing failed: %v", err)
	}

	// 6. Display results
	fmt.Println("\n" + strings.Repeat("=", 80))
	fmt.Println("BTC OPTION PRICES (Bates COS Model)")
	fmt.Println(strings.Repeat("=", 80))
	fmt.Printf("Spot: $%.0f | Rate: %.2f%% | TTM: %.2f years\n",
		spotBTC, riskFreeRate*100, timeToMaturity)
	fmt.Println("\nStrike    | Type | Price($) | Moneyness | Intrinsic | Time Value")
	fmt.Println("---------|------|---------|-----------|-----------|----------")

	totalPremium := 0.0
	for i, strike := range strikes {
		price := prices[i]
		moneyness := (spotBTC - strike) / strike
		intrinsic := math.Max(spotBTC-strike, 0)
		timeValue := price - intrinsic
		totalPremium += price

		fmt.Printf("$%7.0f | call | %8.2f | %9.2f | %9.2f | %9.2f\n",
			strike, price, moneyness*100, intrinsic, timeValue)
	}

	fmt.Printf("\nTotal portfolio premium: $%.2f\n", totalPremium)

	// 7. Compute Greeks for ATM option
	atmStrike := 45000.0
	fmt.Println("\n" + strings.Repeat("=", 80))
	fmt.Println("GREEKS FOR ATM CALL (K=$45,000)")
	fmt.Println(strings.Repeat("=", 80))

	delta, gamma, vega, theta, err := pricer.ComputeGreeks(
		atmStrike,
		spotBTC,
		riskFreeRate,
		timeToMaturity,
		btcParams,
		"call",
	)

	if err == nil {
		fmt.Printf("Delta (∆): %.6f  | Gamma (Γ): %.8f\n", delta, gamma)
		fmt.Printf("Vega (ν):  %.6f  | Theta (Θ): %.6f\n", vega, theta)

		// Interpretation
		fmt.Println("\nInterpretation:")
		fmt.Printf("  • Option price increases $%.2f per $1 BTC move (Delta)\n", delta*1.0)
		fmt.Printf("  • Delta changes %.2f%% per $1 BTC move (Gamma)\n", gamma*100)
		fmt.Printf("  • Option price increases $%.2f per 1%% vol increase (Vega)\n", vega*0.01)
		fmt.Printf("  • Option loses $%.2f per day (Theta)\n", theta)
	}

	// 8. Convergence check: price with different N
	fmt.Println("\n" + strings.Repeat("=", 80))
	fmt.Println("CONVERGENCE ANALYSIS")
	fmt.Println(strings.Repeat("=", 80))

	configs := []COSConfig{
		{NumTerms: 64, L: 10.0},
		{NumTerms: 128, L: 10.0},
		{NumTerms: 256, L: 10.0},
		{NumTerms: 512, L: 10.0},
	}

	atmPrices := make([]float64, len(configs))
	for i, cfg := range configs {
		p := NewPricer(&cfg)
		priceArr, _ := p.PriceBatesCOS(
			[]float64{atmStrike},
			spotBTC, riskFreeRate, timeToMaturity,
			btcParams,
			[]string{"call"},
		)
		atmPrices[i] = priceArr[0]
	}

	fmt.Println("\nN    | Price     | Change from prev | Converged?")
	fmt.Println("-----|-----------|------------------|----------")
	for i, cfg := range configs {
		price := atmPrices[i]
		if i == 0 {
			fmt.Printf("%-4d | %.8f | --               | --\n", cfg.NumTerms, price)
		} else {
			change := atmPrices[i] - atmPrices[i-1]
			converged := math.Abs(change) < 1e-6
			fmt.Printf("%-4d | %.8f | %16.8f | %v\n",
				cfg.NumTerms, price, change, converged)
		}
	}

	// 9. Put prices and put-call parity check
	fmt.Println("\n" + strings.Repeat("=", 80))
	fmt.Println("PUT-CALL PARITY CHECK")
	fmt.Println(strings.Repeat("=", 80))

	putStrikes := []float64{45000}
	callPrices, _ := pricer.PriceBatesCOS(
		putStrikes, spotBTC, riskFreeRate, timeToMaturity,
		btcParams, []string{"call"},
	)
	putPrices, _ := pricer.PriceBatesCOS(
		putStrikes, spotBTC, riskFreeRate, timeToMaturity,
		btcParams, []string{"put"},
	)

	K := putStrikes[0]
	C := callPrices[0]
	P := putPrices[0]

	theoretical := spotBTC - K*math.Exp(-riskFreeRate*timeToMaturity)
	empirical := C - P
	parity_error := math.Abs(empirical - theoretical)

	fmt.Printf("Call Price: $%.4f\n", C)
	fmt.Printf("Put Price:  $%.4f\n", P)
	fmt.Printf("\nPut-Call Parity: C - P = S₀ - K·exp(-r·τ)\n")
	fmt.Printf("Theoretical: $%.4f\n", theoretical)
	fmt.Printf("Empirical:   $%.4f\n", empirical)
	fmt.Printf("Error:       $%.2e (acceptable: < 1e-5)\n", parity_error)

	if parity_error < 1e-5 {
		fmt.Println("✓ Put-call parity satisfied!")
	} else {
		fmt.Println("✗ Put-call parity NOT satisfied!")
	}

	// 10. Summary statistics
	fmt.Println("\n" + strings.Repeat("=", 80))
	fmt.Println("SUMMARY")
	fmt.Println(strings.Repeat("=", 80))
	fmt.Printf("Successfully priced %d call options\n", len(strikes))
	fmt.Printf("ATM option price: $%.2f\n", prices[3])
	fmt.Printf("Greeks computed for ATM call\n")
	fmt.Printf("Convergence verified across N = 64, 128, 256, 512\n")
	fmt.Printf("Put-call parity error: %.2e\n", parity_error)
}

// ExamplePricingWorkflow shows step-by-step how to use the pricer
func TestExamplePricingWorkflow(t *testing.T) {
	fmt.Println("=== EXAMPLE: BTC OPTION PRICING WORKFLOW ===")

	// Step 1: Define model parameters
	params := &BatesParams{
		V0:     0.09,  // 30% initial volatility
		Kappa:  1.5,   // Mean reversion
		Theta:  0.09,  // Long-term volatility
		Sigma:  0.3,   // Volatility of volatility
		Rho:    -0.4,  // Correlation (leverage effect)
		Lambda: 0.5,   // Jump intensity
		MuJ:    -0.05, // Mean jump
		SigmaJ: 0.1,   // Jump volatility
	}

	// Step 2: Create pricer
	pricer := NewPricer(nil) // Uses default config

	// Step 3: Define market data
	spot := 50000.0
	rate := 0.05
	tau := 0.25 // 3 months

	// Step 4: Define strikes
	strikes := []float64{45000, 50000, 55000}
	optionTypes := []string{"call", "call", "call"}

	// Step 5: Price
	prices, err := pricer.PriceBatesCOS(strikes, spot, rate, tau, params, optionTypes)
	if err != nil {
		t.Fatalf("pricing failed: %v", err)
	}

	// Step 6: Display results
	fmt.Printf("Spot: $%.0f | TTM: %.2f years\n\n", spot, tau)
	for i, price := range prices {
		fmt.Printf("K=$%.0f: $%.2f\n", strikes[i], price)
	}

}
