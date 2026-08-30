package compute

import (
	"sort"
	"time"
)

// lerp performs linear interpolation between two points
// Returns y value at x given (x0, y0) and (x1, y1)
func lerp(x0, x1, y0, y1, x float64) float64 {
	if x1 == x0 {
		return y0 // Avoid division by zero
	}
	return y0 + (y1-y0)*(x-x0)/(x1-x0)
}

// linspace generates n evenly spaced points between start and end (inclusive)
func linspace(start, end float64, n int) []float64 {
	if n <= 0 {
		return []float64{}
	}
	if n == 1 {
		return []float64{start}
	}

	result := make([]float64, n)
	step := (end - start) / float64(n-1)
	for i := 0; i < n; i++ {
		result[i] = start + float64(i)*step
	}
	return result
}

// interpolateAlongAxis interpolates IV values along a single axis (strike or time)
// xValues: known x coordinates (strikes or time in days)
// yValues: known IV values at those coordinates
// targetX: x coordinates where we want interpolated values
// Returns: interpolated IV values at targetX positions
func interpolateAlongAxis(xValues, yValues, targetX []float64) []float64 {
	if len(xValues) != len(yValues) || len(xValues) < 2 {
		return nil // Need at least 2 points to interpolate
	}

	// Sort by x values (in case they're not sorted)
	type point struct {
		x, y float64
	}
	points := make([]point, len(xValues))
	for i := range xValues {
		points[i] = point{xValues[i], yValues[i]}
	}
	sort.Slice(points, func(i, j int) bool {
		return points[i].x < points[j].x
	})

	result := make([]float64, len(targetX))
	for i, x := range targetX {
		// Find surrounding points
		idx := sort.Search(len(points), func(j int) bool {
			return points[j].x >= x
		})

		if idx == 0 {
			// Before first point - use first value (no extrapolation)
			result[i] = points[0].y
		} else if idx >= len(points) {
			// After last point - use last value (no extrapolation)
			result[i] = points[len(points)-1].y
		} else {
			// Interpolate between points[idx-1] and points[idx]
			result[i] = lerp(
				points[idx-1].x, points[idx].x,
				points[idx-1].y, points[idx].y,
				x,
			)
		}
	}

	return result
}

// daysToExpiry converts time.Time to days from now
func daysToExpiry(t time.Time) float64 {
	return time.Until(t).Hours() / 24.0
}
