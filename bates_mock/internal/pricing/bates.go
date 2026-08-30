package pricing

import (
	"bates_mock/internal/models"
	"math"
	"math/cmplx"
)

// BatesCharacteristicFunction computes the Bates characteristic function
// Extends Heston with jump component (Merton jump-diffusion)
//
// Bates CF = Heston CF × Jump MGF
// Jump MGF = exp(λT * (exp(iuμ_J - 0.5σ_J²u²) - 1))
//
// References:
//   - Bates (1996): Jumps and Stochastic Volatility
//   - Cont & Tankov (2004): Financial Modelling with Jump Processes
func BatesCharacteristicFunction(
	u complex128,
	T float64,
	params *models.BatesParameters,
	spot float64,
	r float64,
) complex128 {
	// Start with Heston CF
	hestonCF := HestonCharacteristicFunction(u, T, &params.HestonParameters, spot, r)

	// Add jump component
	// Jump MGF: E[exp(iu*J)] where J ~ N(μ_J, σ_J²)
	// = exp(iu*μ_J - 0.5*σ_J²*u²)

	lambda := params.Lambda // Jump intensity (jumps per year)
	muJ := params.MuJ       // Jump mean (log-return)
	sigmaJ := params.SigmaJ // Jump std dev

	// Jump MGF
	jumpMGF := cmplx.Exp(complex(0, real(u)*muJ) - complex(0.5*sigmaJ*sigmaJ, 0)*u*u)

	// Compensator: exp(λT * (MGF - 1))
	// This ensures the process is a martingale under risk-neutral measure
	jumpComponent := cmplx.Exp(complex(lambda*T, 0) * (jumpMGF - complex(1, 0)))

	// Bates CF = Heston CF × Jump Component
	return hestonCF * jumpComponent
}

// BatesCharacteristicFunctionStable is a numerically stable version for short maturities
// Adds damping for T < 1 day to prevent numerical issues
func BatesCharacteristicFunctionStable(
	u complex128,
	T float64,
	params *models.BatesParameters,
	spot float64,
	r float64,
) complex128 {
	// For very short maturities, add damping
	if T < 1.0/365.25 { // Less than 1 day
		// Reduce jump intensity for stability
		dampedParams := *params
		dampedParams.Lambda *= T * 365.25 // Scale by fraction of day
		return BatesCharacteristicFunction(u, T, &dampedParams, spot, r)
	}

	return BatesCharacteristicFunction(u, T, params, spot, r)
}

// ReducesToHeston checks if Bates parameters reduce to Heston (Lambda ≈ 0)
func ReducesToHeston(params *models.BatesParameters) bool {
	return math.Abs(params.Lambda) < 1e-6
}
