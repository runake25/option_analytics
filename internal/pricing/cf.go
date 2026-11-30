package pricing

import (
	"math"
	"math/cmplx"
)

// LogCF returns ln E[exp(iu X)] for X = ln(F_T/F_0) over tau years, using the
// "little Heston trap" form (Albrecher et al. 2007): exp(-d*tau) is the only
// exponential, so the complex logarithm has no branch cut for any maturity.
//
// The forward measure makes F a martingale, so there is no ln(S0) or rate term
// here at all; the -iu*v/2 drift is already inside d. Jump compensation
// lambda*k*tau keeps E[exp(X)] = 1 exactly.
func LogCF(u complex128, tau float64, p *Params) complex128 {
	iu := complex(0, 1) * u
	sig2 := complex(p.Sigma*p.Sigma, 0)
	b := complex(p.Kappa, 0) - complex(p.Rho*p.Sigma, 0)*iu
	d := cmplx.Sqrt(b*b + sig2*(u*u+iu))
	if real(d) < 0 {
		d = -d
	}
	g := (b - d) / (b + d)
	e := cmplx.Exp(-d * complex(tau, 0))
	oneMinusGe := 1 - g*e

	D := (b - d) / sig2 * (1 - e) / oneMinusGe
	C := complex(p.Kappa*p.Theta, 0) / sig2 *
		((b-d)*complex(tau, 0) - 2*cmplx.Log(oneMinusGe/(1-g)))

	k := math.Exp(p.MuJ+0.5*p.SigmaJ*p.SigmaJ) - 1
	jump := cmplx.Exp(iu*complex(p.MuJ, 0)-0.5*u*u*complex(p.SigmaJ*p.SigmaJ, 0)) - 1 - iu*complex(k, 0)
	return C + D*complex(p.V0, 0) + complex(p.Lambda*tau, 0)*jump
}

// cumulants returns c1, c2, c4 of X by central differences of ln phi at 0,
// avoiding a hand-derived closed form that would have to be kept in sync with
// the jump specification.
func cumulants(tau float64, p *Params) (c1, c2, c4 float64) {
	const h = 0.05
	f := func(u float64) complex128 { return LogCF(complex(u, 0), tau, p) }
	p1, m1, p2, m2 := f(h), f(-h), f(2*h), f(-2*h)
	c1 = imag(p1-m1) / (2 * h)
	c2 = -real(p1+m1) / (h * h)
	c4 = real(p2+m2-4*(p1+m1)) / (h * h * h * h)
	return
}
