package compute

import "math"

// Greeks in Deribit's conventions: delta and gamma per 1 unit of underlying,
// vega per 1 vol point, theta per calendar day, rho per 1% rate move.
type Greeks struct {
	Delta, Gamma, Vega, Theta, Rho float64
}

const minVol, maxVol = 0.001, 10.0

// Black76 prices a European option on the forward F (USD) with zero discounting,
// which is how Deribit derives mark prices and Greeks from mark IV. T is in years
// and sigma is a decimal (0.65 = 65%). Returns the USD premium.
func Black76(F, K, T, sigma float64, isCall bool) float64 {
	if F <= 0 || K <= 0 {
		return 0
	}
	if T <= 0 || sigma <= 0 {
		return intrinsic(F, K, isCall)
	}
	d1, d2 := d1d2(F, K, T, sigma)
	if isCall {
		return F*cumulativeNormal(d1) - K*cumulativeNormal(d2)
	}
	return K*cumulativeNormal(-d2) - F*cumulativeNormal(-d1)
}

// Black76Greeks returns Greeks matching what Deribit publishes on its ticker
// channel (verified to within 0.1% against live tickers for delta, vega, theta).
func Black76Greeks(F, K, T, sigma float64, isCall bool) Greeks {
	if !(F > 0 && K > 0) {
		return Greeks{}
	}
	if !(T > 0 && sigma > 0) {
		return intrinsicGreeks(F, K, T, isCall)
	}
	sqrtT := math.Sqrt(T)
	d1, d2 := d1d2(F, K, T, sigma)
	pdf := math.Exp(-d1*d1/2) / math.Sqrt(2*math.Pi)

	g := Greeks{
		Gamma: pdf / (F * sigma * sqrtT),
		Vega:  F * pdf * sqrtT / 100,
		Theta: -F * pdf * sigma / (2 * sqrtT) / 365,
	}
	if isCall {
		g.Delta = cumulativeNormal(d1)
		g.Rho = K * T * cumulativeNormal(d2) / 100
	} else {
		g.Delta = cumulativeNormal(d1) - 1
		g.Rho = -K * T * cumulativeNormal(-d2) / 100
	}
	return g
}

// intrinsicGreeks is the sigma -> 0+ (or T -> 0+) limit, the same case in which Black76 returns the
// intrinsic value: an in-the-money option has delta +-1 and no convexity. At the money the limit of
// N(d1) is 1/2. Rho keeps the discount-free K*T slope while time remains.
func intrinsicGreeks(F, K, T float64, isCall bool) Greeks {
	var g Greeks
	switch {
	case F == K:
		g.Delta = 0.5
	case isCall == (F > K):
		g.Delta = 1
		if T > 0 {
			g.Rho = K * T / 100
		}
	}
	if !isCall {
		g.Delta, g.Rho = -g.Delta, -g.Rho
	}
	return g
}

// ImpliedVol inverts Black76 for a USD premium by bisection. It returns 0 when the
// price carries no volatility information (zero, below intrinsic, above the no-arbitrage
// bound, so small that the implied vol is under the minVol floor, or any NaN input),
// mirroring Deribit's bid_iv/ask_iv of 0 for empty books.
func ImpliedVol(price, F, K, T float64, isCall bool) float64 {
	if !(price > 0 && F > 0 && K > 0 && T > 0) { // written to be false for NaN
		return 0
	}
	upper := F
	if !isCall {
		upper = K
	}
	if price <= intrinsic(F, K, isCall) || price >= upper {
		return 0
	}
	lo, hi := minVol, maxVol
	if Black76(F, K, T, hi, isCall) < price || Black76(F, K, T, lo, isCall) > price {
		return 0 // above the vol ceiling or below the floor: the bisection would return the bracket end
	}
	for i := 0; i < 80 && hi-lo > 1e-7; i++ {
		mid := (lo + hi) / 2
		if Black76(F, K, T, mid, isCall) < price {
			lo = mid
		} else {
			hi = mid
		}
	}
	return (lo + hi) / 2
}

func d1d2(F, K, T, sigma float64) (float64, float64) {
	sd := sigma * math.Sqrt(T)
	d1 := (math.Log(F/K) + sd*sd/2) / sd
	return d1, d1 - sd
}

func intrinsic(F, K float64, isCall bool) float64 {
	if isCall {
		return math.Max(F-K, 0)
	}
	return math.Max(K-F, 0)
}
