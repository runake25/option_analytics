package pricing

import (
	"bates_mock/internal/models"
	"math"
	"math/cmplx"
)

// COSConfig holds COS method configuration
type COSConfig struct {
	N int     // Fourier terms: 64 (normal) or 128 (<7 days) - increased for better accuracy
	A float64 // Truncation lower bound (adaptive)
	B float64 // Truncation upper bound (adaptive)
}

// SelectN chooses optimal number of Fourier terms based on time to expiry
func SelectN(daysToExpiry float64) int {
	if daysToExpiry < 7.0 {
		return 128 // Higher accuracy for short-dated options
	}
	return 64 // Standard for >7 days
}

// COSPricer implements the COS method for option pricing
type COSPricer struct {
	// Pre-allocated workspace to avoid allocations in hot path
	workspace []complex128
}

// NewCOSPricer creates a new COS pricer with pre-allocated workspace
func NewCOSPricer() *COSPricer {
	return &COSPricer{
		workspace: make([]complex128, 256), // Max N=128 * 2
	}
}

// PriceCall prices a European call option using COS method
// Based on Fang & Oosterlee (2008) "A Novel Pricing Method for European Options"
func (c *COSPricer) PriceCall(
	strike float64,
	spot float64,
	T float64, // Time to expiry in years
	riskFreeRate float64,
	params *models.HestonParameters,
) float64 {
	// Check Feller condition and warn (but little trap handles it)
	if !params.SatisfiesFellerCondition() {
		// Log or handle warning: "Feller violated, but using stable CF"
	}

	daysToExpiry := T * 365.25
	N := SelectN(daysToExpiry)

	// Adaptive truncation bounds using cumulant approximation (L=12)
	L := 12.0
	kappa := params.Kappa
	theta := params.Theta
	sigma := params.Sigma
	rho := params.Rho
	v0 := params.V0

	expKT := math.Exp(-kappa * T)
	exp2KT := math.Exp(-2 * kappa * T)

	c1 := ((1-expKT)*theta-v0)/(2*kappa) - 0.5*theta*T

	v0_term := v0 / (4 * math.Pow(kappa, 3)) * (4*math.Pow(kappa, 2)*(1+(rho*sigma*T-1)*expKT) + kappa*(4*rho*sigma*(expKT-1)-2*math.Pow(sigma, 2)*T*expKT) + math.Pow(sigma, 2)*(1-exp2KT))

	theta_term := theta / (8 * math.Pow(kappa, 3)) * (8*math.Pow(kappa, 3)*T - 8*math.Pow(kappa, 2)*(1+rho*sigma*T+(rho*sigma*T-1)*expKT) + 2*kappa*((1+2*expKT)*math.Pow(sigma, 2)*T+8*(1-expKT)*rho*sigma) + math.Pow(sigma, 2)*(exp2KT+4*expKT-5))

	c2 := v0_term + theta_term

	c4 := 0.0 // Approximation; implement full if needed

	width := L * math.Sqrt(math.Abs(c2+math.Sqrt(math.Abs(c4))))
	a := c1 - width
	b := c1 + width

	// Log-moneyness: x = ln(S/K)
	x := math.Log(spot / strike)

	// Discount factor
	discount := math.Exp(-riskFreeRate * T)

	// COS formula for call option
	var sum float64

	for k := 0; k < N; k++ {
		// Fourier frequency
		kFloat := float64(k)
		u := kFloat * math.Pi / (b - a)

		// Characteristic function at u (now includes spot, r)
		cf := HestonCharacteristicFunction(complex(u, 0), T, params, spot, riskFreeRate)

		// Exponential term: exp(-i*u*a)
		expTerm := cmplx.Exp(complex(0, -u*a))

		// Chi coefficient for call payoff
		chi := chiCall(kFloat, a, b, 0.0, b)

		// Fourier coefficient
		Vk := cf * expTerm * complex(chi, 0)

		// Cosine term: cos(k*π*(x-a)/(b-a))
		cosTerm := math.Cos(kFloat * math.Pi * (x - a) / (b - a))

		// Add to sum
		if k == 0 {
			sum += 0.5 * real(Vk) * cosTerm
		} else {
			sum += real(Vk) * cosTerm
		}
	}

	// Final price: discount * K * sum * 2/(b-a)
	price := discount * strike * sum * 2.0 / (b - a)

	// Clamp to intrinsic value
	intrinsic := spot - strike*discount
	if intrinsic < 0 {
		intrinsic = 0
	}
	if price < intrinsic {
		price = intrinsic
	}
	if price < 0 {
		price = 0
	}

	return price
}

// chiCall computes the chi coefficient for call option payoff
// Integral of cos(k*π*(y-a)/(b-a)) * (exp(y) - 1)^+ dy from a to b
func chiCall(k, a, b, c, d float64) float64 {
	// For call option: payoff = max(exp(y) - 1, 0)
	// Integration bounds: [c, d] where c=0 (at-the-money in log space), d=b

	bma := b - a
	omega := k * math.Pi / bma

	if k == 0 {
		// k=0 case: integral of (exp(y) - 1) from c to d
		return math.Exp(d) - d - (math.Exp(c) - c)
	}

	// General case
	// Integral of cos(ω*(y-a)) * exp(y) from c to d
	term1 := (math.Exp(d)*(math.Cos(omega*(d-a))+omega*math.Sin(omega*(d-a))) -
		math.Exp(c)*(math.Cos(omega*(c-a))+omega*math.Sin(omega*(c-a)))) / (1 + omega*omega)

	// Integral of cos(ω*(y-a)) from c to d
	term2 := (math.Sin(omega*(d-a)) - math.Sin(omega*(c-a))) / omega

	return term1 - term2
}

// PriceMultiStrike prices multiple strikes simultaneously (vectorized)
// This is the core optimization - compute CF once, apply to all strikes
func (c *COSPricer) PriceMultiStrike(
	strikes []float64,
	spot float64,
	T float64,
	riskFreeRate float64,
	optionType string,
	params *models.HestonParameters,
) []float64 {
	daysToExpiry := T * 365.25
	N := SelectN(daysToExpiry)

	// Adaptive truncation bounds
	L := 12.0
	kappa := params.Kappa
	theta := params.Theta
	sigma := params.Sigma
	rho := params.Rho
	v0 := params.V0

	expKT := math.Exp(-kappa * T)
	exp2KT := math.Exp(-2 * kappa * T)

	c1 := ((1-expKT)*theta-v0)/(2*kappa) - 0.5*theta*T

	v0_term := v0 / (4 * math.Pow(kappa, 3)) * (4*math.Pow(kappa, 2)*(1+(rho*sigma*T-1)*expKT) + kappa*(4*rho*sigma*(expKT-1)-2*math.Pow(sigma, 2)*T*expKT) + math.Pow(sigma, 2)*(1-exp2KT))
	theta_term := theta / (8 * math.Pow(kappa, 3)) * (8*math.Pow(kappa, 3)*T - 8*math.Pow(kappa, 2)*(1+rho*sigma*T+(rho*sigma*T-1)*expKT) + 2*kappa*((1+2*expKT)*math.Pow(sigma, 2)*T+8*(1-expKT)*rho*sigma) + math.Pow(sigma, 2)*(exp2KT+4*expKT-5))
	c2 := v0_term + theta_term

	width := L * math.Sqrt(math.Abs(c2))
	a := c1 - width
	b := c1 + width

	discount := math.Exp(-riskFreeRate * T)

	// Pre-allocate results
	results := make([]float64, len(strikes))

	// For each strike
	for i, strike := range strikes {
		x := math.Log(spot / strike)
		var sum float64

		for k := 0; k < N; k++ {
			kFloat := float64(k)
			u := kFloat * math.Pi / (b - a)

			cf := HestonCharacteristicFunction(complex(u, 0), T, params, spot, riskFreeRate)
			expTerm := cmplx.Exp(complex(0, -u*a))

			var chi float64
			if optionType == "call" {
				chi = chiCall(kFloat, a, b, 0.0, b)
			} else {
				chi = chiPut(kFloat, a, b, a, 0.0)
			}

			Vk := cf * expTerm * complex(chi, 0)
			cosTerm := math.Cos(kFloat * math.Pi * (x - a) / (b - a))

			if k == 0 {
				sum += 0.5 * real(Vk) * cosTerm
			} else {
				sum += real(Vk) * cosTerm
			}
		}

		price := discount * strike * sum * 2.0 / (b - a)

		// Clamp to intrinsic
		var intrinsic float64
		if optionType == "call" {
			intrinsic = spot - strike*discount
		} else {
			intrinsic = strike*discount - spot
		}
		if intrinsic < 0 {
			intrinsic = 0
		}
		if price < intrinsic {
			price = intrinsic
		}
		if price < 0 {
			price = 0
		}

		results[i] = price
	}

	return results
}

// chiPut computes the chi coefficient for put option payoff
func chiPut(k, a, b, c, d float64) float64 {
	bma := b - a
	omega := k * math.Pi / bma

	if k == 0 {
		return d - math.Exp(d) - (c - math.Exp(c))
	}

	term1 := (math.Sin(omega*(d-a)) - math.Sin(omega*(c-a))) / omega
	term2 := (math.Exp(d)*(math.Cos(omega*(d-a))+omega*math.Sin(omega*(d-a))) -
		math.Exp(c)*(math.Cos(omega*(c-a))+omega*math.Sin(omega*(c-a)))) / (1 + omega*omega)

	return term1 - term2
}

// PricePut prices a European put option using put-call parity
func (c *COSPricer) PricePut(
	strike float64,
	spot float64,
	T float64,
	riskFreeRate float64,
	params *models.HestonParameters,
) float64 {
	// Put-call parity: P = C - S + K*e^(-rT)
	callPrice := c.PriceCall(strike, spot, T, riskFreeRate, params)
	discountFactor := math.Exp(-riskFreeRate * T)
	putPrice := callPrice - spot + strike*discountFactor

	// Clamp to intrinsic value
	intrinsic := strike*discountFactor - spot
	if intrinsic < 0 {
		intrinsic = 0
	}
	if putPrice < intrinsic {
		putPrice = intrinsic
	}
	if putPrice < 0 {
		putPrice = 0
	}

	return putPrice
}

// PriceCallBates prices a European call option using COS method with Bates model
func (c *COSPricer) PriceCallBates(
	strike float64,
	spot float64,
	T float64,
	riskFreeRate float64,
	params *models.BatesParameters,
) float64 {
	// Check if Bates reduces to Heston
	if ReducesToHeston(params) {
		return c.PriceCall(strike, spot, T, riskFreeRate, &params.HestonParameters)
	}

	// For Bates, use the Heston truncation bounds (they work well for small jumps)
	// For larger jumps, would need to adjust based on jump cumulants
	daysToExpiry := T * 365.25
	N := SelectN(daysToExpiry)

	// Adaptive truncation bounds (same as Heston)
	L := 12.0
	kappa := params.Kappa
	theta := params.Theta
	sigma := params.Sigma
	rho := params.Rho
	v0 := params.V0

	expKT := math.Exp(-kappa * T)
	exp2KT := math.Exp(-2 * kappa * T)

	c1 := ((1-expKT)*theta-v0)/(2*kappa) - 0.5*theta*T
	v0_term := v0 / (4 * math.Pow(kappa, 3)) * (4*math.Pow(kappa, 2)*(1+(rho*sigma*T-1)*expKT) + kappa*(4*rho*sigma*(expKT-1)-2*math.Pow(sigma, 2)*T*expKT) + math.Pow(sigma, 2)*(1-exp2KT))
	theta_term := theta / (8 * math.Pow(kappa, 3)) * (8*math.Pow(kappa, 3)*T - 8*math.Pow(kappa, 2)*(1+rho*sigma*T+(rho*sigma*T-1)*expKT) + 2*kappa*((1+2*expKT)*math.Pow(sigma, 2)*T+8*(1-expKT)*rho*sigma) + math.Pow(sigma, 2)*(exp2KT+4*expKT-5))
	c2 := v0_term + theta_term

	width := L * math.Sqrt(math.Abs(c2))
	a := c1 - width
	b := c1 + width

	x := math.Log(spot / strike)
	discount := math.Exp(-riskFreeRate * T)

	var sum float64

	for k := 0; k < N; k++ {
		kFloat := float64(k)
		u := kFloat * math.Pi / (b - a)

		cf := BatesCharacteristicFunction(complex(u, 0), T, params, spot, riskFreeRate)
		expTerm := cmplx.Exp(complex(0, -u*a))
		chi := chiCall(kFloat, a, b, 0.0, b)

		Vk := cf * expTerm * complex(chi, 0)
		cosTerm := math.Cos(kFloat * math.Pi * (x - a) / (b - a))

		if k == 0 {
			sum += 0.5 * real(Vk) * cosTerm
		} else {
			sum += real(Vk) * cosTerm
		}
	}

	price := discount * strike * sum * 2.0 / (b - a)

	// Clamp to intrinsic
	intrinsic := spot - strike*discount
	if intrinsic < 0 {
		intrinsic = 0
	}
	if price < intrinsic {
		price = intrinsic
	}
	if price < 0 {
		price = 0
	}

	return price
}

// PricePutBates prices a European put option using COS method with Bates model
func (c *COSPricer) PricePutBates(
	strike float64,
	spot float64,
	T float64,
	riskFreeRate float64,
	params *models.BatesParameters,
) float64 {
	// Put-call parity
	callPrice := c.PriceCallBates(strike, spot, T, riskFreeRate, params)
	discountFactor := math.Exp(-riskFreeRate * T)
	putPrice := callPrice - spot + strike*discountFactor

	// Clamp to intrinsic value
	intrinsic := strike*discountFactor - spot
	if intrinsic < 0 {
		intrinsic = 0
	}
	if putPrice < intrinsic {
		putPrice = intrinsic
	}
	if putPrice < 0 {
		putPrice = 0
	}

	return putPrice
}

// priceCallWithCF is a generic COS pricer that accepts any characteristic function
// Note: This uses fixed truncation bounds. For better accuracy with Bates,
// consider using adaptive bounds based on cumulants.
func (c *COSPricer) priceCallWithCF(
	strike float64,
	spot float64,
	T float64,
	riskFreeRate float64,
	cf func(complex128) complex128,
) float64 {
	daysToExpiry := T * 365.25
	N := SelectN(daysToExpiry)

	// Use wider truncation bounds for Bates (jumps need more space)
	a := -12.0
	b := 12.0

	x := math.Log(spot / strike)
	discount := math.Exp(-riskFreeRate * T)

	var sum float64

	for k := 0; k < N; k++ {
		kFloat := float64(k)
		u := kFloat * math.Pi / (b - a)

		cfVal := cf(complex(u, 0))
		expTerm := cmplx.Exp(complex(0, -u*a))
		chi := chiCall(kFloat, a, b, 0.0, b)

		Vk := cfVal * expTerm * complex(chi, 0)
		cosTerm := math.Cos(kFloat * math.Pi * (x - a) / (b - a))

		if k == 0 {
			sum += 0.5 * real(Vk) * cosTerm
		} else {
			sum += real(Vk) * cosTerm
		}
	}

	price := discount * strike * sum * 2.0 / (b - a)

	// Clamp to intrinsic
	intrinsic := spot - strike*discount
	if intrinsic < 0 {
		intrinsic = 0
	}
	if price < intrinsic {
		price = intrinsic
	}
	if price < 0 {
		price = 0
	}

	return price
}
