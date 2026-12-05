package model

import (
	"math"
	"sort"
	"time"
)

// nelderMead minimises f over the unit cube [0,1]^n. Vertices are clamped to
// the cube, which makes this a simple bounded variant: the caller maps the
// cube onto its parameter bounds. It stops at the deadline, after maxEvals
// evaluations, or when the simplex has collapsed onto a flat region.
func nelderMead(f func([]float64) float64, x0 []float64, step float64, deadline time.Time, maxEvals int) ([]float64, float64, int) {
	n := len(x0)
	type vertex struct {
		x []float64
		f float64
	}
	evals := 0
	expired := false
	eval := func(x []float64) float64 {
		for i := range x {
			x[i] = math.Min(1, math.Max(0, x[i]))
		}
		// The deadline is enforced per evaluation, not per iteration, so a
		// shrink step or the initial simplex cannot overrun it. Past the
		// deadline candidates score +Inf and are never accepted.
		if evals > 0 && (evals >= maxEvals || !time.Now().Before(deadline)) {
			expired = true
			return math.Inf(1)
		}
		evals++
		return f(x)
	}
	simplex := make([]vertex, n+1)
	simplex[0] = vertex{append([]float64(nil), x0...), 0}
	simplex[0].f = eval(simplex[0].x)
	for i := 0; i < n; i++ {
		x := append([]float64(nil), x0...)
		if x[i]+step > 1 {
			x[i] -= step
		} else {
			x[i] += step
		}
		simplex[i+1] = vertex{x, eval(x)}
	}

	centroid := make([]float64, n)
	trial := func(c, from []float64, coef float64) vertex {
		x := make([]float64, n)
		for i := range x {
			x[i] = c[i] + coef*(from[i]-c[i])
		}
		return vertex{x, eval(x)}
	}
	for evals < maxEvals && time.Now().Before(deadline) {
		sort.Slice(simplex, func(a, b int) bool { return simplex[a].f < simplex[b].f })
		best, worst := simplex[0], simplex[n]
		diam := 0.0
		for _, v := range simplex[1:] {
			for i := range v.x {
				diam = math.Max(diam, math.Abs(v.x[i]-best.x[i]))
			}
		}
		if worst.f-best.f < 1e-13 && diam < 1e-5 {
			break
		}
		for i := range centroid {
			centroid[i] = 0
			for _, v := range simplex[:n] {
				centroid[i] += v.x[i] / float64(n)
			}
		}
		refl := trial(centroid, worst.x, -1)
		if expired {
			break
		}
		switch {
		case refl.f < best.f:
			if exp := trial(centroid, worst.x, -2); exp.f < refl.f {
				simplex[n] = exp
			} else {
				simplex[n] = refl
			}
		case refl.f < simplex[n-1].f:
			simplex[n] = refl
		default:
			var con vertex
			if refl.f < worst.f {
				con = trial(centroid, worst.x, -0.5) // outside contraction
			} else {
				con = trial(centroid, worst.x, 0.5) // inside contraction
			}
			if expired {
				break
			}
			if con.f < math.Min(refl.f, worst.f) {
				simplex[n] = con
				continue
			}
			for i := 1; i <= n; i++ { // shrink toward best
				for j := range simplex[i].x {
					simplex[i].x[j] = best.x[j] + 0.5*(simplex[i].x[j]-best.x[j])
				}
				simplex[i].f = eval(simplex[i].x)
			}
			if expired {
				break
			}
		}
	}
	sort.Slice(simplex, func(a, b int) bool { return simplex[a].f < simplex[b].f })
	return simplex[0].x, simplex[0].f, evals
}
