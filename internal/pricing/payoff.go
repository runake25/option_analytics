package pricing

import "math"

// ============================================================================
// PAYOFF COEFFICIENTS FOR COS METHOD
// ============================================================================
// V_k = (2/(b-a)) · K · χ_k(bounds)
//
// where:
// - For CALL: χ_k(0, b)
// - For PUT:  χ_k(a, 0)
//
// χ_k is the Fourier coefficient of the payoff function

// PayoffCoefficient computes V_k for a given strike and option type
func PayoffCoefficient(k int, strike, a, b float64, isCall bool) float64 {
	var c, d float64

	if isCall {
		c = 0
		d = b
	} else {
		c = a
		d = 0
	}

	chi := chiFunction(k, c, d, a, b)
	return (2.0 / (b - a)) * strike * chi
}

// chiFunction computes χ_k(c,d) the Fourier coefficient of exp(x) on [a,b]
//
// Special case k=0:
//   χ₀(c,d) = exp(d) - exp(c)
//
// General case k≥1:
//   χ_k(c,d) = [1/(1+(k·π/(b-a))²)] · [
//       cos(k·π·(d-a)/(b-a))·exp(d) - cos(k·π·(c-a)/(b-a))·exp(c)
//       + (k·π/(b-a))·sin(k·π·(d-a)/(b-a))·exp(d)
//       - (k·π/(b-a))·sin(k·π·(c-a)/(b-a))·exp(c)
//   ]
func chiFunction(k int, c, d, a, b float64) float64 {
	// Special case: k = 0
	if k == 0 {
		return math.Exp(d) - math.Exp(c)
	}

	// General case: k ≥ 1
	bma := b - a
	kpi := float64(k) * math.Pi / bma
	kpiSq := kpi * kpi

	// Compute arguments
	dArg := kpi * (d - a)
	cArg := kpi * (c - a)

	// Compute terms
	cosDExp := math.Cos(dArg) * math.Exp(d)
	cosCExp := math.Cos(cArg) * math.Exp(c)
	sinDExp := kpi * math.Sin(dArg) * math.Exp(d)
	sinCExp := kpi * math.Sin(cArg) * math.Exp(c)

	numerator := cosDExp - cosCExp + sinDExp - sinCExp
	denominator := 1 + kpiSq

	return numerator / denominator
}

// PayoffCoefficientsSlice computes V_k for k = 0 to N-1
func PayoffCoefficientsSlice(N int, strike, a, b float64, isCall bool) []float64 {
	vk := make([]float64, N)
	for k := 0; k < N; k++ {
		vk[k] = PayoffCoefficient(k, strike, a, b, isCall)
	}
	return vk
}