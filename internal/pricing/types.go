package pricing

import "fmt"

// ============================================================================
// BATES MODEL PARAMETERS
// ============================================================================
// The Bates model combines Heston stochastic volatility with Merton jumps
//
// Model dynamics:
//   dS_t/S_t = (r - λ·k_J)dt + √v_t dW_t^S + (exp(J) - 1)dN_t
//   dv_t = κ(θ - v_t)dt + σ_v√v_t dW_t^v
//
// Parameters:
type BatesParams struct {
	// Heston parameters
	V0    float64 // Initial variance (v₀ > 0)
	Kappa float64 // Mean reversion speed (κ > 0)
	Theta float64 // Long-term variance (θ > 0)
	Sigma float64 // Volatility of volatility (σ_v > 0)
	Rho   float64 // Correlation between dW_S and dW_v (-1 < ρ < 1)

	// Merton jump parameters
	Lambda float64 // Jump intensity (λ ≥ 0, jumps per year)
	MuJ    float64 // Mean log-jump size (μ_J ∈ ℝ)
	SigmaJ float64 // Volatility of log-jump size (σ_J ≥ 0)
}

// ============================================================================
// COS METHOD CONFIGURATION
// ============================================================================
type COSConfig struct {
	NumTerms int     // N: number of Fourier terms (typically 128-512)
	L        float64 // L: truncation parameter (typically 10-15)
	Tol      float64 // Tolerance for convergence checks (typically 1e-10)
}

// ============================================================================
// OPTION PRICING RESULT
// ============================================================================
type OptionPriceResult struct {
	Strike     float64
	OptionType string // "call" or "put"
	Price      float64
	Spot       float64
	Maturity   float64
}

// ============================================================================
// VALIDATION AND DEFAULTS
// ============================================================================

// ValidateParams checks parameter constraints
func (p *BatesParams) Validate() error {
	if p.V0 <= 0 {
		return fmt.Errorf("V0 must be positive, got %v", p.V0)
	}
	if p.Kappa <= 0 {
		return fmt.Errorf("Kappa must be positive, got %v", p.Kappa)
	}
	if p.Theta <= 0 {
		return fmt.Errorf("Theta must be positive, got %v", p.Theta)
	}
	if p.Sigma <= 0 {
		return fmt.Errorf("Sigma must be positive, got %v", p.Sigma)
	}
	if p.Rho <= -1 || p.Rho >= 1 {
		return fmt.Errorf("Rho must be in (-1, 1), got %v", p.Rho)
	}
	if p.Lambda < 0 {
		return fmt.Errorf("Lambda must be non-negative, got %v", p.Lambda)
	}
	if p.SigmaJ < 0 {
		return fmt.Errorf("SigmaJ must be non-negative, got %v", p.SigmaJ)
	}

	// Feller condition: 2*κ*θ ≥ σ_v²
	fellerLHS := 2 * p.Kappa * p.Theta
	fellerRHS := p.Sigma * p.Sigma
	if fellerLHS < fellerRHS {
		return fmt.Errorf("Feller condition violated: 2*κ*θ=%v < σ_v²=%v", fellerLHS, fellerRHS)
	}

	return nil
}

// DefaultCOSConfig returns recommended COS configuration for crypto options
func DefaultCOSConfig() COSConfig {
	return COSConfig{
		NumTerms: 256,  // Use 256 for BTC/ETH (higher vol than equities)
		L:        12.0, // Use 12 for crypto's high volatility
		Tol:      1e-10,
	}
}

// HighPrecisionCOSConfig returns configuration for maximum accuracy
func HighPrecisionCOSConfig() COSConfig {
	return COSConfig{
		NumTerms: 512,
		L:        15.0,
		Tol:      1e-12,
	}
}

// FastCOSConfig returns configuration for speed (trades accuracy)
func FastCOSConfig() COSConfig {
	return COSConfig{
		NumTerms: 128,
		L:        10.0,
		Tol:      1e-8,
	}
}