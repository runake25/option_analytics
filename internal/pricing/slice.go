package pricing

import (
	"errors"
	"math"
)

type Config struct {
	N int     // cosine terms
	L float64 // truncation half-width in standard deviations
}

func DefaultConfig() Config { return Config{N: 256, L: 10} }

// Slice holds the strike-independent part of a COS expansion for one expiry.
type Slice struct {
	Tau  float64
	a, b float64
	w    []float64 // Re[phi(u_k) exp(-i u_k a)], u_k = k*pi/(b-a)
}

func NewSlice(p Params, tau float64, cfg Config) (*Slice, error) {
	if err := p.Validate(); err != nil {
		return nil, err
	}
	if !(tau > 0) || math.IsInf(tau, 0) {
		return nil, errors.New("tau must be positive and finite")
	}
	if cfg.N < 8 || !(cfg.L > 0) {
		return nil, errors.New("invalid COS config")
	}
	c1, c2, c4 := cumulants(tau, &p)
	if !(c2 > 0) || math.IsNaN(c1) || math.IsInf(c2, 0) {
		return nil, errors.New("degenerate cumulants")
	}
	half := cfg.L * math.Sqrt(c2+math.Sqrt(math.Max(c4, 0)))
	a, b := c1-half, c1+half
	s := &Slice{Tau: tau, a: a, b: b, w: make([]float64, cfg.N)}
	step := math.Pi / (b - a)
	for k := range s.w {
		u := float64(k) * step
		phi := LogCF(complex(u, 0), tau, &p)
		// exp(lnphi - i u a)
		mag := math.Exp(real(phi))
		ang := imag(phi) - u*a
		s.w[k] = mag * math.Cos(ang)
	}
	for _, v := range s.w {
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return nil, errors.New("characteristic function not finite")
		}
	}
	return s, nil
}

// Price returns the USD price of a European option on forward F with strike K.
// The out-of-the-money side is integrated directly (it is the small, well
// conditioned number) and the other side follows from put-call parity
// C - P = F - K, which therefore holds exactly.
func (s *Slice) Price(F, K float64, isCall bool) float64 {
	otmCall := K >= F
	v := s.otm(F, K, otmCall)
	switch {
	case isCall == otmCall:
		return v
	case isCall:
		return v + F - K
	default:
		return v - (F - K)
	}
}

// otm prices the call (isCall) or put by COS. Calls integrate the payoff over
// X > -x and puts over X < -x, where x = ln(F/K); the payoff is F*exp(X) - K in
// forward-return coordinates, so the truncation range [a,b] stays fixed for
// every strike.
func (s *Slice) otm(F, K float64, isCall bool) float64 {
	x := math.Log(F / K)
	var c, d float64
	if isCall {
		c, d = math.Max(s.a, -x), s.b
	} else {
		c, d = s.a, math.Min(s.b, -x)
	}
	if !(c < d) {
		return 0
	}
	L := s.b - s.a
	ec, ed := math.Exp(c), math.Exp(d)
	step := math.Pi / L

	// Rotations of exp(i*k*step*(.-a)) avoid a sin/cos call per term.
	sinC, cosC := math.Sincos(step * (c - s.a))
	sinD, cosD := math.Sincos(step * (d - s.a))
	rcC, rsC, rcD, rsD := 1.0, 0.0, 1.0, 0.0

	sum := 0.5 * s.w[0] * (F*(ed-ec) - K*(d-c))
	for k := 1; k < len(s.w); k++ {
		rcC, rsC = rcC*cosC-rsC*sinC, rsC*cosC+rcC*sinC
		rcD, rsD = rcD*cosD-rsD*sinD, rsD*cosD+rcD*sinD
		om := float64(k) * step
		chi := (rcD*ed - rcC*ec + om*(rsD*ed-rsC*ec)) / (1 + om*om)
		psi := (rsD - rsC) / om
		sum += s.w[k] * (F*chi - K*psi)
	}
	v := 2 / L * sum
	if !isCall {
		v = -v
	}
	return v
}

// Delta returns dPrice/dF by central difference with the variance state and
// all parameters held fixed. Because the model lives in forward-return
// coordinates this is a sticky-moneyness delta: implied vol is a function of
// K/F, so a rise in F slides the strike down the smile.
func (s *Slice) Delta(F, K float64, isCall bool) float64 {
	h := 1e-4 * F
	return (s.Price(F+h, K, isCall) - s.Price(F-h, K, isCall)) / (2 * h)
}
