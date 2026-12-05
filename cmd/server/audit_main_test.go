package main

// Audit tests for the cmd/server seam. Each test is named after its finding in
// .audit/findings-api.md and asserts the correct behaviour, so it fails until the bug is fixed.

import (
	"math"
	"testing"
)

// cfg-01: envFloat falls back to the default on a parse error, but strconv.ParseFloat succeeds on
// "NaN" and "Inf". MAX_STRIKE_DISTANCE=NaN then makes every strike comparison false (empty
// universe -> the startup retry loop ends in log.Fatalf) and =Inf disables the strike filter.
func TestAudit_cfg01_EnvFloatRejectsNonFiniteValues(t *testing.T) {
	for _, v := range []string{"NaN", "Inf", "+Inf", "-Inf"} {
		t.Run(v, func(t *testing.T) {
			t.Setenv("AUDIT_ENV_FLOAT", v)
			got := envFloat("AUDIT_ENV_FLOAT", 0.4)
			if math.IsNaN(got) || math.IsInf(got, 0) {
				t.Fatalf("envFloat(%q) = %v, want the default 0.4", v, got)
			}
		})
	}
}
