package pricing

import (
	"math"
	"math/cmplx"
)

// ============================================================================
// BATES CHARACTERISTIC FUNCTION - NUMERICALLY STABLE VERSION
// ============================================================================
// φ(u) = E[exp(i·u·ln(S_T/S_0)) | ℱ_0] = exp(i·u·ln(S₀) + A(τ,u) + B(τ,u)·v₀)
//
// Reference: Fang & Oosterlee (2008), equations for Bates model
// With numerical stability enhancements for production use

const (
	minAbsComplex = 1e-15  // Minimum absolute value threshold
	maxRealExp    = 700.0  // Maximum exponent for real part
	minRealExp    = -700.0 // Minimum exponent for real part
)

// BatesCharacteristicFunction evaluates the Bates characteristic function at point u
// NUMERICALLY STABLE VERSION
func BatesCharacteristicFunction(u complex128, tau, rate float64, params *BatesParams, v0 float64) complex128 {
	// Input validation
	if tau <= 0 || math.IsNaN(tau) || math.IsInf(tau, 0) {
		return complex(math.NaN(), math.NaN())
	}

	// Jump compensation: k_J = exp(μ_J + σ_J²/2) - 1
	kJ := jumpCompensation(params.MuJ, params.SigmaJ)

	// Compute d = √[(ρ·σ_v·i·u - κ)² + σ_v²·(i·u + u²)]
	// CRITICAL: Choose branch such that Re(d) ≥ 0
	d := computeD(u, params)

	// Guard against NaN from sqrt
	if math.IsNaN(real(d)) || math.IsNaN(imag(d)) {
		return complex(math.NaN(), math.NaN())
	}

	// Compute g = (κ - ρ·σ_v·i·u - d) / (κ - ρ·σ_v·i·u + d)
	rhoSigmaV := complex(0, params.Rho*params.Sigma)
	kappa := complex(params.Kappa, 0)

	numeratorG := kappa - rhoSigmaV*u - d
	denominatorG := kappa - rhoSigmaV*u + d

	// Guard against division by zero
	if cmplx.Abs(denominatorG) < minAbsComplex {
		return complex(math.NaN(), math.NaN())
	}

	g := numeratorG / denominatorG

	// Guard against NaN in g
	if math.IsNaN(real(g)) || math.IsNaN(imag(g)) {
		return complex(math.NaN(), math.NaN())
	}

	// Compute B(τ,u) with numerical safeguards
	B := computeBSafe(u, tau, params, d, g)

	// Guard against NaN in B
	if math.IsNaN(real(B)) || math.IsNaN(imag(B)) {
		return complex(math.NaN(), math.NaN())
	}

	// Compute A(τ,u) with numerical safeguards
	A := computeASafe(u, tau, rate, params, d, g, kJ)

	// Guard against NaN in A
	if math.IsNaN(real(A)) || math.IsNaN(imag(A)) {
		return complex(math.NaN(), math.NaN())
	}

	// φ(u) = exp(i·u·ln(S₀) + A + B·v₀)
	// Note: We omit i·u·ln(S₀) here, it's handled in the main pricing loop
	v0Complex := complex(v0, 0)
	exponent := A + B*v0Complex

	// Guard against overflow
	if real(exponent) > maxRealExp {
		exponent = complex(maxRealExp, imag(exponent))
	}
	if real(exponent) < minRealExp {
		exponent = complex(minRealExp, imag(exponent))
	}

	result := cmplx.Exp(exponent)

	// Final guard
	if math.IsNaN(real(result)) || math.IsNaN(imag(result)) {
		return complex(0, 0) // Return 0 instead of NaN
	}

	return result
}

// computeD computes d = √[(ρ·σ_v·i·u - κ)² + σ_v²·(i·u + u²)]
// IMPORTANT: We choose the branch such that Re(d) ≥ 0
func computeD(u complex128, params *BatesParams) complex128 {
	rhoSigmaV := complex(0, params.Rho*params.Sigma)
	kappa := complex(params.Kappa, 0)

	term1 := rhoSigmaV*u - kappa
	term1Squared := term1 * term1

	sigmaVSquared := complex(params.Sigma*params.Sigma, 0)
	term2 := sigmaVSquared * (complex(0, 1)*u + u*u)

	underSquareRoot := term1Squared + term2

	// Guard against NaN input
	if math.IsNaN(real(underSquareRoot)) || math.IsNaN(imag(underSquareRoot)) {
		return complex(math.NaN(), math.NaN())
	}

	// Compute square root
	d := cmplx.Sqrt(underSquareRoot)

	// Ensure Re(d) ≥ 0 by flipping sign if necessary
	if real(d) < 0 {
		d = -d
	}

	return d
}

// computeBSafe computes B(τ,u) with numerical stability
// B(τ,u) = [(κ - ρ·σ_v·i·u - d) / σ_v²] · [(1 - exp(-d·τ)) / (1 - g·exp(-d·τ))]
func computeBSafe(u complex128, tau float64, params *BatesParams, d, g complex128) complex128 {
	rhoSigmaV := complex(0, params.Rho*params.Sigma)
	kappa := complex(params.Kappa, 0)
	sigmaV := complex(params.Sigma, 0)

	// Prefactor: (κ - ρ·σ_v·i·u - d) / σ_v²
	numerator := kappa - rhoSigmaV*u - d
	denominator := sigmaV * sigmaV
	prefactor := numerator / denominator

	// Compute exp(-d·τ) with overflow protection
	dTau := -d * complex(tau, 0)

	// Check for overflow
	if real(dTau) < minRealExp {
		// exp(-d·τ) ≈ 0
		return prefactor // Numerator/denominator → 1/0, handle carefully
	}

	expMinusDTau := cmplx.Exp(dTau)

	// Numerator of fraction: 1 - exp(-d·τ)
	numeratorFraction := 1 - expMinusDTau

	// Denominator of fraction: 1 - g·exp(-d·τ)
	denominatorFraction := 1 - g*expMinusDTau

	// Guard against division by zero
	denominatorAbs := cmplx.Abs(denominatorFraction)
	if denominatorAbs < minAbsComplex {
		// Avoid division by zero: use small denominator
		if denominatorAbs < 1e-16 {
			// This means 1 ≈ g·exp(-d·τ), which suggests specific regime
			// Return 0 to be safe (this is a degenerate case)
			return complex(0, 0)
		}
	}

	fraction := numeratorFraction / denominatorFraction

	// Guard for NaN
	if math.IsNaN(real(fraction)) || math.IsNaN(imag(fraction)) {
		return complex(0, 0)
	}

	return prefactor * fraction
}

// computeASafe computes A(τ,u) with numerical stability
// A(τ,u) = i·u·(r-λ·k_J)·τ
//   - (κ·θ/σ_v²)·[(κ-ρ·σ_v·i·u-d)·τ - 2·ln((1-g·exp(-d·τ))/(1-g))]
//   - λ·τ·[exp(i·u·μ_J - 0.5·u²·σ_J²) - 1]
func computeASafe(u complex128, tau, rate float64, params *BatesParams, d, g complex128, kJ float64) complex128 {
	rhoSigmaV := complex(0, params.Rho*params.Sigma)
	kappa := complex(params.Kappa, 0)
	sigmaV := complex(params.Sigma, 0)

	// ========== FIRST TERM ==========
	// i·u·(r-λ·k_J)·τ
	drift := (rate - params.Lambda*kJ) * tau
	firstTerm := complex(0, 1) * u * complex(drift, 0)

	// ========== SECOND TERM ==========
	// (κ·θ/σ_v²)·[(κ-ρ·σ_v·i·u-d)·τ - 2·ln((1-g·exp(-d·τ))/(1-g))]
	prefactor := complex(params.Kappa*params.Theta, 0) / (sigmaV * sigmaV)

	subTerm1 := (kappa - rhoSigmaV*u - d) * complex(tau, 0)

	// Compute exp(-d·τ) with overflow protection
	dTau := -d * complex(tau, 0)
	var expMinusDTau complex128
	if real(dTau) < minRealExp {
		expMinusDTau = 0 // exp becomes negligible
	} else {
		expMinusDTau = cmplx.Exp(dTau)
	}

	// Log term: ln((1-g·exp(-d·τ))/(1-g))
	logArg1 := 1 - g*expMinusDTau
	logArg2 := 1 - g

	// Guard against log of zero or near-zero
	arg1Abs := cmplx.Abs(logArg1)
	arg2Abs := cmplx.Abs(logArg2)

	var logTerm complex128
	if arg1Abs < minAbsComplex || arg2Abs < minAbsComplex {
		// Degenerate case: return 0 for this term
		logTerm = 0
	} else {
		logTerm = cmplx.Log(logArg1) - cmplx.Log(logArg2)

		// Guard for NaN
		if math.IsNaN(real(logTerm)) || math.IsNaN(imag(logTerm)) {
			logTerm = 0
		}
	}

	subTerm2 := -2 * logTerm

	secondTerm := prefactor * (subTerm1 + subTerm2)

	// Guard for NaN
	if math.IsNaN(real(secondTerm)) || math.IsNaN(imag(secondTerm)) {
		secondTerm = 0
	}

	// ========== THIRD TERM ==========
	// λ·τ·[exp(i·u·μ_J - 0.5·u²·σ_J²) - 1]
	jumpExponent := complex(0, 1)*u*complex(params.MuJ, 0) - 0.5*u*u*complex(params.SigmaJ*params.SigmaJ, 0)

	// Guard for overflow in jump exponent
	if real(jumpExponent) > maxRealExp {
		jumpExponent = complex(maxRealExp, imag(jumpExponent))
	}
	if real(jumpExponent) < minRealExp {
		jumpExponent = complex(minRealExp, imag(jumpExponent))
	}

	jumpTerm := complex(params.Lambda*tau, 0) * (cmplx.Exp(jumpExponent) - 1)

	// Guard for NaN
	if math.IsNaN(real(jumpTerm)) || math.IsNaN(imag(jumpTerm)) {
		jumpTerm = 0
	}

	A := firstTerm + secondTerm + jumpTerm

	// Final guard for NaN
	if math.IsNaN(real(A)) || math.IsNaN(imag(A)) {
		return complex(0, 0)
	}

	return A
}
