// Package model periodically calibrates a Bates (Heston + Merton jumps) model
// to the live option chain held in the in-memory store and publishes, per
// instrument, the model implied vol, its residual to the Deribit mark, whether
// the model price falls outside the bid/ask, and the model delta.
package model

import (
	"context"
	"errors"
	"log"
	"math"
	"os"
	"sort"
	"strconv"
	"sync/atomic"
	"time"

	"crypto-options-analytics/internal/compute"
	"crypto-options-analytics/internal/pricing"
	"crypto-options-analytics/internal/types"
)

// Source is the part of the state store the calibrator reads.
type Source interface {
	GetOptions(ctx context.Context, underlying, optionType string) ([]*types.OptionState, error)
}

// InstrumentFit is the model view of one instrument.
type InstrumentFit struct {
	ModelIV       float64 `json:"model_iv"`       // percent
	IVResidual    float64 `json:"iv_residual"`    // mark_iv - model_iv, vol points
	OutsideQuotes bool    `json:"outside_quotes"` // model price outside [bid, ask]
	ModelDelta    float64 `json:"model_delta"`
	// InRange: the instrument lies in the region the model was fitted on
	// (expiry >= MinDays, OTM-equivalent |delta| >= fitMinDelta). Outside it
	// ModelIV/IVResidual are still published for display but OutsideQuotes is
	// always false.
	InRange bool `json:"in_range"`
}

// Result is one published calibration. It is immutable once published.
type Result struct {
	Underlying  string                   `json:"underlying"`
	FittedAt    time.Time                `json:"fitted_at"`
	DurationMS  int64                    `json:"duration_ms"`
	Params      pricing.Params           `json:"params"`
	RMSEVolPts  float64                  `json:"rmse_vol_pts"`
	N           int                      `json:"n"`
	MinDays     float64                  `json:"min_days"` // shortest expiry used in the fit
	Instruments map[string]InstrumentFit `json:"instruments"`
}

const (
	defaultMinDays = 7.0  // shorter expiries have smiles one parameter set cannot fit
	fitMinDelta    = 0.05 // OTM |delta| range of the fit is [fitMinDelta, 0.5]
	rangeTol       = 0.01 // tolerance on the in_range delta edge
	minPoints      = 16
	maxFitPoints   = 200 // points used inside the optimiser; all are scored afterwards
)

// minDaysFromEnv reads MODEL_MIN_DAYS, defaulting to defaultMinDays.
func minDaysFromEnv() float64 {
	if v, err := strconv.ParseFloat(os.Getenv("MODEL_MIN_DAYS"), 64); err == nil && v >= 0 {
		return v
	}
	return defaultMinDays
}

// otmDelta is the |delta| of the out-of-the-money option at the same strike and
// expiry (by put-call parity), computed from the mark IV.
func otmDelta(o *types.OptionState) float64 {
	tau := o.DaysToExpiry / 365
	d := math.Abs(compute.Black76Greeks(o.UnderlyingPrice, o.Strike, tau, o.MarkIV/100, true).Delta)
	if math.IsNaN(d) {
		return 0
	}
	return math.Min(d, 1-d)
}

// Calibrator owns the calibration loop. Readers use Latest, which never blocks.
type Calibrator struct {
	src         Source
	underlying  []string
	interval    time.Duration
	budget      time.Duration
	minDays     float64
	cfg         pricing.Config
	results     map[string]*atomic.Pointer[Result]
	warm        map[string]pricing.Params // touched only by the loop goroutine
	nowFn       func() time.Time
	lastAttempt map[string]string
}

func NewCalibrator(src Source, underlyings []string, interval time.Duration) *Calibrator {
	c := &Calibrator{
		src:         src,
		underlying:  underlyings,
		interval:    interval,
		budget:      3 * time.Second,
		minDays:     minDaysFromEnv(),
		cfg:         pricing.Config{N: 128, L: 10},
		results:     map[string]*atomic.Pointer[Result]{},
		warm:        map[string]pricing.Params{},
		nowFn:       time.Now,
		lastAttempt: map[string]string{},
	}
	for _, u := range underlyings {
		c.results[u] = new(atomic.Pointer[Result])
	}
	return c
}

// Latest returns the most recent calibration, or nil before the first one.
func (c *Calibrator) Latest(underlying string) *Result {
	if p := c.results[underlying]; p != nil {
		return p.Load()
	}
	return nil
}

// Run calibrates every interval until ctx ends. Underlyings are processed one
// after another so at most one core-second per budget is ever in flight.
func (c *Calibrator) Run(ctx context.Context) {
	t := time.NewTimer(5 * time.Second) // let the feed fill the store first
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		for _, u := range c.underlying {
			if ctx.Err() != nil {
				return
			}
			if _, err := c.Calibrate(ctx, u); err != nil {
				if msg := err.Error(); c.lastAttempt[u] != msg {
					c.lastAttempt[u] = msg
					log.Printf("model: %s calibration skipped: %v", u, err)
				}
			} else {
				delete(c.lastAttempt, u)
			}
		}
		t.Reset(c.interval)
	}
}

type point struct {
	F, K, tau float64
	isCall    bool
	iv        float64 // decimal
	w         float64
	grp       int
}

type group struct {
	tau float64
}

// Calibrate fits and publishes one underlying. It is exported for tests; the
// loop goroutine is the only production caller.
func (c *Calibrator) Calibrate(ctx context.Context, underlying string) (*Result, error) {
	start := time.Now()
	opts, err := c.src.GetOptions(ctx, underlying, "")
	if err != nil {
		return nil, err
	}
	groups, pts := c.buildSet(opts)
	if len(pts) < minPoints || len(groups) < 2 {
		return nil, errNotEnough{len(pts), len(groups)}
	}

	fitPts := pts
	if len(pts) > maxFitPoints {
		fitPts = make([]point, maxFitPoints)
		for i := range fitPts {
			fitPts[i] = pts[i*len(pts)/maxFitPoints]
		}
	}

	x0, step := c.startVector(underlying, pts)
	deadline := start.Add(c.budget)
	if d, ok := ctx.Deadline(); ok && d.Before(deadline) {
		deadline = d
	}
	obj := func(u []float64) float64 { return c.loss(fromUnit(u), groups, fitPts) }
	best, bestF := x0, obj(x0)
	optimised := false
	for restart := 0; restart < 5 && time.Now().Before(deadline) && ctx.Err() == nil; restart++ {
		optimised = true
		x, f, _ := nelderMead(obj, best, step, deadline, 1<<30)
		improved := bestF - f
		if f < bestF {
			best, bestF = x, f
		}
		if improved < 1e-3*bestF { // converged: a restart would not move it
			break
		}
		step = math.Max(step/2, 0.02)
	}
	if !optimised {
		// No optimiser step ran (context or time budget already spent): the start vector was never fitted,
		// so publishing it would show a guess as a calibration, and a warm start would re-date old parameters.
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		return nil, errors.New("calibration budget spent before the optimiser ran")
	}
	params := fromUnit(best)
	c.warm[underlying] = params

	res := &Result{Underlying: underlying, Params: params, N: len(pts), MinDays: c.minDays}
	res.Instruments = c.score(opts, params, groups)
	res.RMSEVolPts = c.rmse(params, groups, pts)
	res.FittedAt = c.nowFn().UTC()
	res.DurationMS = time.Since(start).Milliseconds()
	c.results[underlying].Store(res)
	return res, nil
}

type errNotEnough struct{ points, expiries int }

func (e errNotEnough) Error() string {
	return "not enough usable quotes: " + itoa(e.points) + " points over " + itoa(e.expiries) + " expiries"
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b [20]byte
	i := len(b)
	for ; n > 0; n /= 10 {
		i--
		b[i] = byte('0' + n%10)
	}
	return string(b[i:])
}

// buildSet selects the calibration points: out-of-the-money options at least
// minDays from expiry with open interest and a two-sided quote carrying IVs.
func (c *Calibrator) buildSet(opts []*types.OptionState) ([]group, []point) {
	type acc struct {
		sumDays float64
		n       int
	}
	byExp := map[string]*acc{}
	var order []string
	for _, o := range opts {
		if !c.usable(o) || otmDelta(o) < fitMinDelta {
			continue
		}
		a := byExp[o.Expiration]
		if a == nil {
			a = &acc{}
			byExp[o.Expiration] = a
			order = append(order, o.Expiration)
		}
		a.sumDays += o.DaysToExpiry
		a.n++
	}
	sort.Slice(order, func(i, j int) bool {
		return byExp[order[i]].sumDays/float64(byExp[order[i]].n) < byExp[order[j]].sumDays/float64(byExp[order[j]].n)
	})
	idx := map[string]int{}
	groups := make([]group, len(order))
	for i, e := range order {
		idx[e] = i
		groups[i] = group{tau: byExp[e].sumDays / float64(byExp[e].n) / 365}
	}
	var pts []point
	for _, o := range opts {
		if !c.usable(o) {
			continue
		}
		isCall := o.OptionType == "call"
		if isCall != (o.Strike >= o.UnderlyingPrice) {
			continue // keep only the OTM side
		}
		if otmDelta(o) < fitMinDelta {
			continue // far wings are noise-dominated
		}
		g := idx[o.Expiration]
		vega := compute.Black76Greeks(o.UnderlyingPrice, o.Strike, groups[g].tau, o.MarkIV/100, isCall).Vega
		if !(vega > 0) {
			continue
		}
		pts = append(pts, point{F: o.UnderlyingPrice, K: o.Strike, tau: groups[g].tau, isCall: isCall, iv: o.MarkIV / 100, w: vega, grp: g})
	}
	return dropEmptyGroups(groups, pts)
}

// dropEmptyGroups removes expiries that kept no point (quoted only in the money, or zero vega) and renumbers
// the points. Such a group would still count toward the two-expiry minimum and cost a COS slice per loss call.
func dropEmptyGroups(groups []group, pts []point) ([]group, []point) {
	newIdx := make([]int, len(groups))
	for i := range newIdx {
		newIdx[i] = -1
	}
	for _, p := range pts {
		newIdx[p.grp] = 0
	}
	kept := groups[:0:0]
	for i, g := range groups {
		if newIdx[i] == 0 {
			newIdx[i] = len(kept)
			kept = append(kept, g)
		}
	}
	for i := range pts {
		pts[i].grp = newIdx[pts[i].grp]
	}
	return kept, pts
}

func (c *Calibrator) usable(o *types.OptionState) bool {
	return o.DaysToExpiry >= c.minDays && o.OpenInterest > 0 &&
		o.UnderlyingPrice > 0 && o.Strike > 0 && o.MarkIV > 0 &&
		o.BidPrice > 0 && o.AskPrice > 0 && o.BidIV > 0 && o.AskIV > 0
}

// Parameter bounds, in the order of toVec/fromUnit.
var lo = [8]float64{0.01, 0.1, 0.01, 0.05, -0.9, 0, -0.5, 0.03}
var hi = [8]float64{4, 8, 4, 3, 0.5, 10, 0.5, 1}

func fromUnit(u []float64) pricing.Params {
	v := func(i int) float64 { return lo[i] + u[i]*(hi[i]-lo[i]) }
	return pricing.Params{V0: v(0), Kappa: v(1), Theta: v(2), Sigma: v(3), Rho: v(4), Lambda: v(5), MuJ: v(6), SigmaJ: v(7)}
}

func toUnit(p pricing.Params) []float64 {
	raw := [8]float64{p.V0, p.Kappa, p.Theta, p.Sigma, p.Rho, p.Lambda, p.MuJ, p.SigmaJ}
	u := make([]float64, 8)
	for i := range u {
		u[i] = math.Min(1, math.Max(0, (raw[i]-lo[i])/(hi[i]-lo[i])))
	}
	return u
}

// startVector warm-starts from the previous fit, else from a typical crypto
// surface scaled to the observed vol level.
func (c *Calibrator) startVector(underlying string, pts []point) ([]float64, float64) {
	if p, ok := c.warm[underlying]; ok {
		return toUnit(p), 0.05
	}
	var s, w float64
	for _, p := range pts {
		s += p.w * p.iv * p.iv
		w += p.w
	}
	v := math.Min(4, math.Max(0.01, s/w))
	return toUnit(pricing.Params{V0: v, Kappa: 2, Theta: v, Sigma: 1, Rho: -0.1, Lambda: 1, MuJ: -0.05, SigmaJ: 0.15}), 0.15
}

const badLoss = 1e3

// loss is the vega-weighted mean squared IV error (decimal vol) plus a soft
// penalty for violating the Feller condition.
func (c *Calibrator) loss(p pricing.Params, groups []group, pts []point) float64 {
	slices := make([]*pricing.Slice, len(groups))
	for i, g := range groups {
		s, err := pricing.NewSlice(p, g.tau, c.cfg)
		if err != nil {
			return badLoss
		}
		slices[i] = s
	}
	var sum, wsum float64
	for i := range pts {
		pt := &pts[i]
		price := slices[pt.grp].Price(pt.F, pt.K, pt.isCall)
		if math.IsNaN(price) {
			return badLoss
		}
		d := solveIV(price, pt.F, pt.K, pt.tau, pt.isCall, pt.iv) - pt.iv
		sum += pt.w * d * d
		wsum += pt.w
	}
	l := sum / wsum
	if gap := p.FellerGap(); gap < 0 {
		r := -gap / (p.Sigma * p.Sigma)
		l += 2e-6 * r * r
	}
	return l
}

func (c *Calibrator) rmse(p pricing.Params, groups []group, pts []point) float64 {
	slices := make([]*pricing.Slice, len(groups))
	for i, g := range groups {
		s, err := pricing.NewSlice(p, g.tau, c.cfg)
		if err != nil {
			return math.NaN()
		}
		slices[i] = s
	}
	var sq float64
	for _, pt := range pts {
		iv := compute.ImpliedVol(slices[pt.grp].Price(pt.F, pt.K, pt.isCall), pt.F, pt.K, pt.tau, pt.isCall)
		d := (iv - pt.iv) * 100
		sq += d * d
	}
	return math.Sqrt(sq / float64(len(pts)))
}

// score evaluates the fitted model on every option in the store with a
// positive time to expiry, not only on the calibration set.
func (c *Calibrator) score(opts []*types.OptionState, p pricing.Params, _ []group) map[string]InstrumentFit {
	type acc struct {
		sum float64
		n   int
	}
	days := map[string]*acc{}
	for _, o := range opts {
		if o.DaysToExpiry > 0 && o.UnderlyingPrice > 0 && o.Strike > 0 {
			a := days[o.Expiration]
			if a == nil {
				a = &acc{}
				days[o.Expiration] = a
			}
			a.sum += o.DaysToExpiry
			a.n++
		}
	}
	slices := map[string]*pricing.Slice{}
	taus := map[string]float64{}
	for e, a := range days {
		tau := a.sum / float64(a.n) / 365
		taus[e] = tau
		if s, err := pricing.NewSlice(p, tau, c.cfg); err == nil {
			slices[e] = s
		}
	}
	out := make(map[string]InstrumentFit, len(opts))
	for _, o := range opts {
		s := slices[o.Expiration]
		if s == nil || o.DaysToExpiry <= 0 || o.UnderlyingPrice <= 0 || o.Strike <= 0 {
			continue
		}
		F, isCall := o.UnderlyingPrice, o.OptionType == "call"
		price := s.Price(F, o.Strike, isCall)
		iv := compute.ImpliedVol(price, F, o.Strike, taus[o.Expiration], isCall)
		if iv <= 0 || math.IsNaN(price) {
			continue
		}
		f := InstrumentFit{
			ModelIV:    iv * 100,
			IVResidual: o.MarkIV - iv*100,
			ModelDelta: s.Delta(F, o.Strike, isCall),
		}
		f.InRange = o.DaysToExpiry >= c.minDays && otmDelta(o) >= fitMinDelta-rangeTol
		if f.InRange && o.BidPrice > 0 && o.AskPrice > 0 {
			coin := price / F
			f.OutsideQuotes = coin < o.BidPrice || coin > o.AskPrice
		}
		out[o.InstrumentName] = f
	}
	return out
}

// solveIV inverts Black-76 with a bracketed Newton iteration started at guess,
// which converges in two or three steps because the guess is the market IV.
// It falls back to the bisection in compute for pathological inputs.
func solveIV(price, F, K, T float64, isCall bool, guess float64) float64 {
	intrinsic := math.Max(F-K, 0)
	upper := F
	if !isCall {
		intrinsic, upper = math.Max(K-F, 0), K
	}
	if !(price > intrinsic) || price >= upper {
		return 0
	}
	lo, hi := 0.001, 10.0
	s := math.Min(8, math.Max(0.02, guess))
	sqrtT := math.Sqrt(T)
	for i := 0; i < 14; i++ {
		sd := s * sqrtT
		d1 := (math.Log(F/K) + sd*sd/2) / sd
		d2 := d1 - sd
		var p float64
		if isCall {
			p = F*ncdf(d1) - K*ncdf(d2)
		} else {
			p = K*ncdf(-d2) - F*ncdf(-d1)
		}
		diff := p - price
		if math.Abs(diff) < 1e-10*F {
			return s
		}
		if diff > 0 {
			hi = s
		} else {
			lo = s
		}
		vega := F * math.Exp(-d1*d1/2) * 0.3989422804014327 * sqrtT
		n := s - diff/vega
		if !(vega > 1e-14) || !(n > lo && n < hi) {
			n = (lo + hi) / 2
		}
		s = n
	}
	return compute.ImpliedVol(price, F, K, T, isCall)
}

func ncdf(x float64) float64 { return 0.5 * math.Erfc(-x/math.Sqrt2) }
