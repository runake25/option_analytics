package pricing

import (
	"bates_mock/internal/models"
	"math"
	"math/cmplx"
	"testing"
)

func TestHestonCharacteristicFunction(t *testing.T) {
	params := models.DefaultHestonParameters()
	spot := 100000.0
	r := 0.0
	T := 0.25 // 3 months

	// Test φ(0) = 1 (fundamental property)
	u := complex(0, 0)
	cf := HestonCharacteristicFunction(u, T, params, spot, r)

	// For u=0, CF should equal exp(i*0*(log(S)+rT)) = 1
	if math.Abs(real(cf)-1.0) > 1e-10 || math.Abs(imag(cf)) > 1e-10 {
		t.Errorf("φ(0) should equal 1, got %v", cf)
	}

	// Test that CF is finite for reasonable inputs
	u = complex(0.5, 0.5)
	cf = HestonCharacteristicFunction(u, T, params, spot, r)

	if math.IsNaN(real(cf)) || math.IsNaN(imag(cf)) || math.IsInf(real(cf), 0) || math.IsInf(imag(cf), 0) {
		t.Errorf("CF should be finite, got %v", cf)
	}

	// Test that CF magnitude decreases as |u| increases (typical behavior)
	u1 := complex(1, 0)
	u2 := complex(2, 0)
	cf1 := HestonCharacteristicFunction(u1, T, params, spot, r)
	cf2 := HestonCharacteristicFunction(u2, T, params, spot, r)

	if cmplx.Abs(cf2) > cmplx.Abs(cf1) {
		t.Logf("Warning: CF magnitude should typically decrease with |u|: |φ(1)|=%f, |φ(2)|=%f", cmplx.Abs(cf1), cmplx.Abs(cf2))
	}

	t.Logf("φ(0) = %v", HestonCharacteristicFunction(complex(0, 0), T, params, spot, r))
	t.Logf("φ(0.5+0.5i) = %v", HestonCharacteristicFunction(complex(0.5, 0.5), T, params, spot, r))
	t.Logf("φ(1) = %v", HestonCharacteristicFunction(complex(1, 0), T, params, spot, r))
}

func TestFellerCondition(t *testing.T) {
	tests := []struct {
		name     string
		params   *models.HestonParameters
		expected bool
	}{
		{
			name: "Satisfies Feller",
			params: &models.HestonParameters{
				Kappa: 2.0,
				Theta: 0.04,
				Sigma: 0.2, // 2*2*0.04 = 0.16 > 0.04
			},
			expected: true,
		},
		{
			name: "Violates Feller",
			params: &models.HestonParameters{
				Kappa: 1.0,
				Theta: 0.04,
				Sigma: 0.5, // 2*1*0.04 = 0.08 < 0.25
			},
			expected: false,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			result := tt.params.SatisfiesFellerCondition()
			if result != tt.expected {
				t.Errorf("SatisfiesFellerCondition() = %v, want %v", result, tt.expected)
			}
		})
	}
}

func TestHestonParametersValidation(t *testing.T) {
	tests := []struct {
		name     string
		params   *models.HestonParameters
		expected bool
	}{
		{
			name:     "Valid default parameters",
			params:   models.DefaultHestonParameters(),
			expected: true,
		},
		{
			name: "Invalid V0 too high",
			params: &models.HestonParameters{
				V0:    1.5,
				Theta: 0.04,
				Kappa: 2.0,
				Sigma: 0.5,
				Rho:   -0.7,
			},
			expected: false,
		},
		{
			name: "Invalid Rho out of range",
			params: &models.HestonParameters{
				V0:    0.04,
				Theta: 0.04,
				Kappa: 2.0,
				Sigma: 0.5,
				Rho:   -1.5,
			},
			expected: false,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			result := tt.params.IsValid()
			if result != tt.expected {
				t.Errorf("IsValid() = %v, want %v", result, tt.expected)
			}
		})
	}
}
