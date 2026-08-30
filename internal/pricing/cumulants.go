package pricing

import "math"

// ============================================================================
// BATES MODEL CUMULANTS
// ============================================================================
// The COS method requires cumulants of the log-return distribution
// For Bates model: combines Heston variance and Merton jump contributions

// Cumulants holds the first 4 cumulants
type Cumulants struct {
	C1 float64 // First cumulant (mean)
	C2 float64 // Second cumulant (variance)
	C4 float64 // Fourth cumulant (kurtosis)
}

// ComputeCumulants computes cumulants for the Bates model at maturity τ
//
// Reference: Fang & Oosterlee (2008), Appendix equations
//
// c₁ = (r - λ·k_J)·τ + [(1-exp(-κ·τ))/(2κ)]·(θ-v₀) - 0.5·θ·τ + λ·τ·μ_J
//
// c₂ = [σ_v²·(κ·τ-1+exp(-κ·τ)) + κ²·τ·(v₀-θ)]/κ³ + λ·τ·(μ_J²+σ_J²)
//
// c₄ ≈ 0 (approximated for simplicity)
func ComputeCumulants(tau, rate float64, params *BatesParams) *Cumulants {
	// Jump compensation: k_J = E[exp(J) - 1]
	kJ := jumpCompensation(params.MuJ, params.SigmaJ)

	// Precompute exponentials
	expMinusKappaTau := math.Exp(-params.Kappa * tau)
	oneMinusExpMinusKappaTau := 1 - expMinusKappaTau

	// First cumulant (mean)
	c1 := (rate - params.Lambda*kJ) * tau
	c1 += oneMinusExpMinusKappaTau / (2 * params.Kappa) * (params.Theta - params.V0)
	c1 -= 0.5 * params.Theta * tau
	c1 += params.Lambda * tau * params.MuJ

	// Second cumulant (variance)
	// Heston contribution
	hestonVar := params.Sigma * params.Sigma * (params.Kappa*tau - 1 + expMinusKappaTau)
	hestonVar += params.Kappa * params.Kappa * tau * (params.V0 - params.Theta)
	hestonVar /= (params.Kappa * params.Kappa * params.Kappa)

	// Jump contribution
	jumpVar := params.Lambda * tau * (params.MuJ*params.MuJ + params.SigmaJ*params.SigmaJ)

	c2 := hestonVar + jumpVar

	// Fourth cumulant: approximated as 0 (often used in practice)
	c4 := 0.0

	return &Cumulants{
		C1: c1,
		C2: c2,
		C4: c4,
	}
}

// jumpCompensation computes k_J = exp(μ_J + σ_J²/2) - 1
func jumpCompensation(muJ, sigmaJ float64) float64 {
	exponent := muJ + 0.5*sigmaJ*sigmaJ
	return math.Exp(exponent) - 1.0
}

// ComputeTruncationRange computes [a, b] from cumulants
//
// a = c₁ - L·√(c₂ + √c₄)
// b = c₁ + L·√(c₂ + √c₄)
//
// This defines the truncation range for the density support
func ComputeTruncationRange(cum *Cumulants, L float64) (float64, float64) {
	// Handle potentially negative c₄
	c4Pos := math.Max(cum.C4, 0)
	sqrtC4 := math.Sqrt(c4Pos)

	// Compute spread
	spread := L * math.Sqrt(cum.C2+sqrtC4)

	a := cum.C1 - spread
	b := cum.C1 + spread

	return a, b
}