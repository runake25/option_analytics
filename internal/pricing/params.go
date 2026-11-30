// Package pricing prices European options under the Bates model (Heston
// stochastic volatility plus Merton log-normal jumps) with the COS method of
// Fang & Oosterlee (2008).
//
// Everything is expressed in the forward measure: the state variable is
// X = ln(F_T/F_0), whose characteristic function does not depend on F_0 or the
// strike. One Slice therefore prices every strike of an expiry, in either
// direction, from a single set of characteristic-function evaluations. This
// matches Deribit's convention of pricing off the expiry forward with zero
// discounting.
package pricing

import (
	"fmt"
	"math"
)

type Params struct {
	V0     float64 `json:"v0"`
	Kappa  float64 `json:"kappa"`
	Theta  float64 `json:"theta"`
	Sigma  float64 `json:"sigma_v"`
	Rho    float64 `json:"rho"`
	Lambda float64 `json:"lambda"`
	MuJ    float64 `json:"mu_j"`
	SigmaJ float64 `json:"sigma_j"`
}

// Validate deliberately does not enforce the Feller condition: crypto surfaces
// are usually fitted best with 2*kappa*theta < sigma_v^2, and the little-trap
// characteristic function stays stable there.
func (p Params) Validate() error {
	switch {
	case !(p.V0 > 0):
		return fmt.Errorf("v0 must be positive, got %v", p.V0)
	case !(p.Kappa > 0):
		return fmt.Errorf("kappa must be positive, got %v", p.Kappa)
	case !(p.Theta > 0):
		return fmt.Errorf("theta must be positive, got %v", p.Theta)
	case !(p.Sigma > 0):
		return fmt.Errorf("sigma_v must be positive, got %v", p.Sigma)
	case !(p.Rho > -1 && p.Rho < 1):
		return fmt.Errorf("rho must be in (-1,1), got %v", p.Rho)
	case !(p.Lambda >= 0):
		return fmt.Errorf("lambda must be non-negative, got %v", p.Lambda)
	case !(p.SigmaJ >= 0):
		return fmt.Errorf("sigma_j must be non-negative, got %v", p.SigmaJ)
	case math.IsNaN(p.MuJ) || math.IsInf(p.MuJ, 0):
		return fmt.Errorf("mu_j must be finite, got %v", p.MuJ)
	}
	return nil
}

// FellerGap returns 2*kappa*theta - sigma_v^2; the variance process stays
// strictly positive iff it is >= 0.
func (p Params) FellerGap() float64 {
	return 2*p.Kappa*p.Theta - p.Sigma*p.Sigma
}
