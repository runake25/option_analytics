package pricing

import (
	"fmt"
	"math"
	"math/cmplx"
)

// ============================================================================
// BATES MODEL COS PRICER - MAIN ENGINE
// ============================================================================

// Pricer holds configuration for COS method pricing
type Pricer struct {
	Config COSConfig
}

// NewPricer creates a new COS pricer with default configuration
func NewPricer(config *COSConfig) *Pricer {
	if config == nil {
		defaultConfig := DefaultCOSConfig()
		config = &defaultConfig
	}
	return &Pricer{Config: *config}
}

// PriceBatesCOS prices European options using the Bates model and COS method
//
// Reference: Fang & Oosterlee (2008)
// "A Novel Pricing Method for European Options Based on Fourier-Cosine Series Expansion"
//
// ALGORITHM:
//  1. Compute cumulants c₁, c₂, c₄
//  2. Compute truncation range [a, b]
//  3. Pre-compute constants
//  4. For each strike:
//     a. Compute log-moneyness x = ln(S₀/K)
//     b. Compute COS sum
//     c. Apply discounting
//
// INPUTS:
//
//	strikes:    Array of strike prices K
//	spot:       Current spot price S₀
//	rate:       Risk-free rate r
//	tau:        Time to maturity τ (in years)
//	params:     Bates model parameters
//	optionTypes: "call" or "put" for each strike
//
// OUTPUTS:
//
//	prices: Array of option prices
//	error:  Any validation errors
func (p *Pricer) PriceBatesCOS(
	strikes []float64,
	spot, rate, tau float64,
	params *BatesParams,
	optionTypes []string,
) ([]float64, error) {
	// Validate inputs
	if err := params.Validate(); err != nil {
		return nil, fmt.Errorf("invalid parameters: %w", err)
	}

	if len(strikes) == 0 {
		return nil, fmt.Errorf("no strikes provided")
	}

	if len(strikes) != len(optionTypes) {
		return nil, fmt.Errorf("strikes and optionTypes length mismatch")
	}

	if spot <= 0 {
		return nil, fmt.Errorf("spot must be positive")
	}

	if tau <= 0 {
		return nil, fmt.Errorf("tau must be positive")
	}

	// Step 1: Compute cumulants
	cum := ComputeCumulants(tau, rate, params)

	// Step 2: Compute truncation range [a, b] ONCE
	a, b := ComputeTruncationRange(cum, p.Config.L)

	// Step 3: Pre-compute constants
	piOverBmA := math.Pi / (b - a)
	discountFactor := math.Exp(-rate * tau)

	// Initialize results
	prices := make([]float64, len(strikes))

	// Step 4: Price each strike
	for i, strike := range strikes {
		// CRITICAL: Compute log-moneyness INSIDE the loop for each strike
		x := math.Log(spot / strike)

		// Validate option type
		isCall := false
		if optionTypes[i] == "call" {
			isCall = true
		} else if optionTypes[i] != "put" {
			return nil, fmt.Errorf("invalid option type at index %d: %s", i, optionTypes[i])
		}

		// Compute COS sum
		sum := p.cosSummation(x, strike, a, b, piOverBmA, tau, rate, params, isCall)

		// Apply discounting and normalization
		// COS formula: V = exp(-r*tau) * (2/(b-a)) * (1/π) * Re(sum)
		prices[i] = discountFactor * (2.0 / (b - a)) / math.Pi * real(sum)
	}

	return prices, nil
}

// PriceMultipleStrikes prices options for multiple strikes in parallel
// This is optimized for pricing many strikes at once
func (p *Pricer) PriceMultipleStrikes(
	strikes []float64,
	spot, rate, tau float64,
	params *BatesParams,
	optionTypes []string,
) ([]float64, error) {
	// For now, use sequential implementation
	// TODO: Add parallel pricing with goroutines for better performance
	return p.PriceBatesCOS(strikes, spot, rate, tau, params, optionTypes)
}

// cosSummation computes the main COS summation for a single strike
//
// Sum = Σ[k=0 to N-1] Re{φ(k·π/(b-a)) · exp(i·k·π·(x-a)/(b-a))} · V_k
func (p *Pricer) cosSummation(
	x, strike, a, b, piOverBmA, tau, rate float64,
	params *BatesParams,
	isCall bool,
) complex128 {
	sum := complex(0, 0)

	for k := 0; k < p.Config.NumTerms; k++ {
		// 1. Evaluate characteristic function at u = k·π/(b-a)
		u := complex(0, float64(k)*piOverBmA)
		phi := BatesCharacteristicFunction(u, tau, rate, params, params.V0)

		// 2. Compute phase factor: exp(i·k·π·(x-a)/(b-a))
		phase := complex(0, float64(k)*piOverBmA*(x-a))
		phaseFactor := cmplx.Exp(phase)

		// 3. Compute payoff coefficient V_k
		vk := PayoffCoefficient(k, strike, a, b, isCall)

		// 4. Accumulate: φ(u) · exp(phase) · V_k
		sum += phi * phaseFactor * complex(vk, 0)
	}

	return sum
}

// ComputeGreeks computes option Greeks using finite differences
// Note: Analytical Greeks would be more efficient but require more derivatives
func (p *Pricer) ComputeGreeks(
	strike, spot, rate, tau float64,
	params *BatesParams,
	optionType string,
) (delta, gamma, vega, theta float64, err error) {
	// Base price
	prices, err := p.PriceBatesCOS(
		[]float64{strike},
		spot, rate, tau,
		params,
		[]string{optionType},
	)
	if err != nil {
		return 0, 0, 0, 0, err
	}
	basePrice := prices[0]

	// Delta: dV/dS
	dS := spot * 0.0001 // 0.01% bump
	upPrices, _ := p.PriceBatesCOS(
		[]float64{strike},
		spot+dS, rate, tau,
		params,
		[]string{optionType},
	)
	delta = (upPrices[0] - basePrice) / dS

	// Gamma: d²V/dS²
	downPrices, _ := p.PriceBatesCOS(
		[]float64{strike},
		spot-dS, rate, tau,
		params,
		[]string{optionType},
	)
	gamma = (upPrices[0] - 2*basePrice + downPrices[0]) / (dS * dS)

	// Vega: dV/d(vol)
	dVol := 0.0001 // 0.01% bump
	paramsUp := *params
	paramsUp.V0 += dVol * dVol * params.V0 // Bump variance

	volPrices, _ := p.PriceBatesCOS(
		[]float64{strike},
		spot, rate, tau,
		&paramsUp,
		[]string{optionType},
	)
	vega = (volPrices[0] - basePrice) / dVol

	// Theta: -dV/dt (note the negative sign)
	dTau := 1.0 / 365.0 // 1 day
	timePrices, _ := p.PriceBatesCOS(
		[]float64{strike},
		spot, rate, tau-dTau,
		params,
		[]string{optionType},
	)
	theta = -(timePrices[0] - basePrice) / dTau

	return delta, gamma, vega, theta, nil
}
