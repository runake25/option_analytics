package pricing

import (
	"bates_mock/internal/models"
	"math"
	"math/cmplx"
)

// HestonCharacteristicFunction computes the stable Heston CF using little trap formulation
// This version is used by the COS pricer and includes forward term
// Assumes q=0 (no dividend); includes forward term exp(i u (log(spot) + r*T))
//
// References:
//   - Albrecher et al. (2007): The Little Heston Trap
//   - Lord & Kahl (2010): Complex logarithms in Heston
func HestonCharacteristicFunction(
	u complex128,
	T float64,
	params *models.HestonParameters,
	spot float64,
	r float64,
) complex128 {
	v0 := params.V0
	theta := params.Theta
	kappa := params.Kappa
	sigma := params.Sigma
	rho := params.Rho

	// Degenerate case: if sigma is very small, use Black-Scholes
	if sigma < 1e-8 {
		uReal := real(u)
		return cmplx.Exp(complex(0, uReal*(math.Log(spot)+r*T)) - complex(0.5*v0*T, 0)*u*u)
	}

	// Little trap formulation (stable)
	// Use g = (b - d)/(b + d), with b = kappa - rho*sigma*i*u
	b := complex(kappa, -rho*sigma*imag(u))

	// d = sqrt(b² + sigma²*(u² + i*u))
	// Go's cmplx.Sqrt returns principal branch with Re(d) >= 0
	d := cmplx.Sqrt(b*b + complex(sigma*sigma, 0)*(u*u+complex(0, real(u))))

	g := (b - d) / (b + d)
	expDT := cmplx.Exp(-d * complex(T, 0))
	gExpDT := g * expDT

	termLog := (complex(1, 0) - gExpDT) / (complex(1, 0) - g)

	// D term
	D := (b - d) / complex(sigma*sigma, 0) * (complex(1, 0) - expDT) / (complex(1, 0) - gExpDT)

	// C term
	C := complex(kappa*theta, 0) / complex(sigma*sigma, 0) *
		((b-d)*complex(T, 0) - complex(2, 0)*cmplx.Log(termLog))

	// Full CF: exp(i u (log S0 + r T)) * exp(C + D v0)
	forward := complex(0, real(u)*(math.Log(spot)+r*T))

	return cmplx.Exp(forward + C + D*complex(v0, 0))
}
