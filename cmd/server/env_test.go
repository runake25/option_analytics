package main

import (
	"math"
	"testing"
)

// envFloat falls back to the default on a parse error, but strconv.ParseFloat succeeds on
// "NaN" and "Inf". MAX_STRIKE_DISTANCE=NaN then makes every strike comparison false (empty
// universe -> the startup retry loop ends in log.Fatalf) and =Inf disables the strike filter.
func TestEnvFloatRejectsNonFiniteValues(t *testing.T) {
	for _, v := range []string{"NaN", "Inf", "+Inf", "-Inf"} {
		t.Run(v, func(t *testing.T) {
			t.Setenv("TEST_ENV_FLOAT", v)
			got := envFloat("TEST_ENV_FLOAT", 0.4)
			if math.IsNaN(got) || math.IsInf(got, 0) {
				t.Fatalf("envFloat(%q) = %v, want the default 0.4", v, got)
			}
		})
	}
}
