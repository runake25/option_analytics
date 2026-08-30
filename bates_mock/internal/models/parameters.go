package models

// HestonParameters represents the 5 Heston model parameters
type HestonParameters struct {
	V0    float64 `json:"v0"`    // Initial variance
	Theta float64 `json:"theta"` // Long-term variance
	Kappa float64 `json:"kappa"` // Mean reversion speed
	Sigma float64 `json:"sigma"` // Vol of vol
	Rho   float64 `json:"rho"`   // Correlation
}

// BatesParameters extends Heston with jump components
type BatesParameters struct {
	HestonParameters
	Lambda float64 `json:"lambda"`  // Jump intensity
	MuJ    float64 `json:"mu_j"`    // Jump mean
	SigmaJ float64 `json:"sigma_j"` // Jump std dev
}

// IsValid checks if Heston parameters are within valid bounds
func (p *HestonParameters) IsValid() bool {
	return p.V0 >= 0.001 && p.V0 <= 1.0 &&
		p.Theta >= 0.001 && p.Theta <= 1.0 &&
		p.Kappa >= 0.1 && p.Kappa <= 10.0 &&
		p.Sigma >= 0.01 && p.Sigma <= 2.0 &&
		p.Rho >= -0.99 && p.Rho <= 0.99
}

// SatisfiesFellerCondition checks if 2*Kappa*Theta >= Sigma^2
// This ensures the variance process stays positive
func (p *HestonParameters) SatisfiesFellerCondition() bool {
	return 2*p.Kappa*p.Theta >= p.Sigma*p.Sigma
}

// IsValid checks if Bates parameters are within valid bounds
func (p *BatesParameters) IsValid() bool {
	return p.HestonParameters.IsValid() &&
		p.Lambda >= 0.0 && p.Lambda <= 10.0 &&
		p.MuJ >= -0.5 && p.MuJ <= 0.5 &&
		p.SigmaJ >= 0.01 && p.SigmaJ <= 0.5
}

// DefaultHestonParameters returns reasonable default parameters for testing
func DefaultHestonParameters() *HestonParameters {
	return &HestonParameters{
		V0:    0.04, // 20% initial vol
		Theta: 0.04, // 20% long-term vol
		Kappa: 2.0,  // Mean reversion speed
		Sigma: 0.5,  // Vol of vol
		Rho:   -0.7, // Negative correlation (typical for equity-like)
	}
}

// DefaultBatesParameters returns reasonable default parameters for testing
func DefaultBatesParameters() *BatesParameters {
	return &BatesParameters{
		HestonParameters: *DefaultHestonParameters(),
		Lambda:           0.1,   // Low jump intensity
		MuJ:              -0.05, // Slightly negative jumps
		SigmaJ:           0.15,  // Jump volatility
	}
}
