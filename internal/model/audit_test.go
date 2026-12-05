package model

import (
	"context"
	"testing"
	"time"

	"crypto-options-analytics/internal/types"
)

// Audit tests for the model seam. Each test is named after its finding in
// .audit/findings-pricing.md and asserts the correct behaviour, so it fails
// today and passes once the finding is fixed.

// pricing-03: nelderMead documents that it stops "after maxEvals evaluations".
// The loop only checks the budget between iterations, and one iteration can
// spend up to n+2 evaluations (reflect, expand or contract, shrink), so the
// returned count exceeds maxEvals.
func TestAuditPricing03NelderMeadHonoursMaxEvals(t *testing.T) {
	x0 := []float64{0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5}
	sphere := func(x []float64) float64 {
		s := 0.0
		for i, v := range x {
			d := v - 0.3 - 0.05*float64(i)
			s += d * d
		}
		return s
	}
	for _, maxEvals := range []int{10, 12, 20, 30, 50, 200} {
		calls := 0
		f := func(x []float64) float64 { calls++; return sphere(x) }
		_, _, evals := nelderMead(f, x0, 0.15, time.Now().Add(time.Hour), maxEvals)
		if calls != evals {
			t.Fatalf("reported evals %d != actual %d", evals, calls)
		}
		if evals > maxEvals {
			t.Errorf("maxEvals=%d but %d evaluations were spent", maxEvals, evals)
		}
	}
}

// pricing-04: Calibrate with a context whose deadline has already passed never
// enters the optimiser, but still scores the untouched starting guess and
// publishes it as a calibration. Readers of Latest then see a model IV and
// residual for every instrument from parameters that were never fitted.
func TestAuditPricing04ExpiredContextPublishesUnfittedModel(t *testing.T) {
	c := NewCalibrator(fakeSource{syntheticChain(t, truth)}, []string{"BTC"}, time.Minute)
	ctx, cancel := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
	defer cancel()
	res, err := c.Calibrate(ctx, "BTC")
	if err == nil && res != nil && c.Latest("BTC") == res {
		t.Errorf("published a result from zero optimiser steps (rmse %.2f vol pts) with nil error", res.RMSEVolPts)
	}
}

// pricing-05: buildSet creates a group for every expiry that has an
// in-range quote on either side, but keeps only the out-of-the-money side as
// points. An expiry quoted only in the money (for example calls below the
// forward) becomes a group with no points, and still counts toward the
// "at least two expiries" check in Calibrate, so a single-expiry set is fitted.
func TestAuditPricing05BuildSetCountsExpiryWithoutPoints(t *testing.T) {
	var opts []*types.OptionState
	for _, o := range syntheticChain(t, truth) {
		if o.Expiration == "EXP4" && (o.OptionType == "call") == (o.Strike >= o.UnderlyingPrice) {
			continue // drop the OTM side of one expiry
		}
		opts = append(opts, o)
	}
	c := NewCalibrator(fakeSource{opts}, []string{"BTC"}, time.Minute)
	groups, pts := c.buildSet(opts)
	has := make([]bool, len(groups))
	for _, p := range pts {
		has[p.grp] = true
	}
	for g, ok := range has {
		if !ok {
			t.Errorf("group %d (tau=%.4f y) has no calibration points but counts as an expiry (%d groups)", g, groups[g].tau, len(groups))
		}
	}
}
