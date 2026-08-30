// File: internal/filter/preprocess.go
// Prepares calibration data for Bates model optimizer
// Stage 3: Weight computation and array preparation

package filter

import (
	"fmt"
	"math"
)

// WeightingScheme defines how to weight options
type WeightingScheme int

const (
	WeightVega     WeightingScheme = iota // Vega-only (industry standard)
	WeightVolume                          // Volume-only
	WeightCombined                        // Vega × Volume
	WeightEqual                           // Equal weights
)

// WeightConfig configures weighting
type WeightConfig struct {
	Scheme          WeightingScheme
	MinVega         float64 // Exclude vega < this
	NormalizePerSet bool    // Normalize to sum=1.0
	RiskFreeRate    float64 // Annual risk-free rate
}

// DefaultWeightConfig returns Jump Trading-grade defaults
func DefaultWeightConfig() WeightConfig {
	return WeightConfig{
		Scheme:          WeightVega,
		MinVega:         0.01,
		NormalizePerSet: true,
		RiskFreeRate:    0.00, // 0% for crypto
	}
}

// CalibrationData contains prepared data for Bates calibration
// Flat arrays for optimizer performance
type CalibrationData struct {
	// Flat arrays (optimizer hot path)
	Strikes     []float64
	MarketIVs   []float64 // In DECIMAL (0.455, not 45.5%)
	OptionTypes []int     // 1=call, -1=put
	Weights     []float64

	// Metadata
	SpotPrice    float64
	Maturity     float64 // In YEARS
	RiskFreeRate float64

	// Statistics
	NumPoints   int
	TotalWeight float64
	AvgWeight   float64
	MinWeight   float64
	MaxWeight   float64

	// Quality indicators
	NumCalls          int
	NumPuts           int
	NumATM            int
	AvgVega           float64
	WeightedAvgVega   float64
	TotalVolumeUSD    float64
	VegaConcentration float64 // Max/avg weight
}

// Preprocess prepares an ExpirySet for calibration
// No redundant filtering - trusts the filter stage
func Preprocess(set ExpirySet, config WeightConfig, atmThreshold float64) (CalibrationData, error) {
	if len(set.Options) == 0 {
		return CalibrationData{}, fmt.Errorf("empty expiry set")
	}

	// Pre-allocate arrays
	capacity := len(set.Options)
	strikes := make([]float64, 0, capacity)
	marketIVs := make([]float64, 0, capacity)
	optionTypes := make([]int, 0, capacity)
	rawWeights := make([]float64, 0, capacity)

	// Get spot and maturity
	spotPrice := set.Options[0].UnderlyingPrice
	maturity := set.ExpiryDays / 365.25

	// Statistics
	numCalls := 0
	numPuts := 0
	numATM := 0
	totalVega := 0.0
	totalVolume := 0.0

	// Extract data and compute weights
	for _, opt := range set.Options {
		// Minimal validation (trust filter stage)
		if opt.Vega < config.MinVega {
			continue
		}
		if opt.MarkIV <= 0 || !IsFinite(opt.MarkIV) {
			continue
		}

		// Convert IV to decimal
		marketIV := ConvertIVToDecimal(opt.MarkIV)

		// Compute weight
		var weight float64
		switch config.Scheme {
		case WeightVega:
			weight = opt.Vega
		case WeightVolume:
			weight = opt.VolumeUSD
		case WeightCombined:
			weight = opt.Vega * opt.VolumeUSD
		case WeightEqual:
			weight = 1.0
		default:
			weight = opt.Vega
		}

		if weight <= 0 {
			continue
		}

		// Append to arrays
		strikes = append(strikes, opt.Strike)
		marketIVs = append(marketIVs, marketIV)

		if opt.OptionType == "call" {
			optionTypes = append(optionTypes, 1)
			numCalls++
		} else {
			optionTypes = append(optionTypes, -1)
			numPuts++
		}

		rawWeights = append(rawWeights, weight)

		// Statistics
		totalVega += opt.Vega
		totalVolume += opt.VolumeUSD

		// ATM detection (reuse shared function)
		metrics := ComputeMetrics(opt, atmThreshold)
		if metrics.IsATM {
			numATM++
		}
	}

	numPoints := len(strikes)
	if numPoints == 0 {
		return CalibrationData{}, fmt.Errorf("no valid points after vega filtering (min: %.4f)", config.MinVega)
	}

	// Normalize weights
	weights := make([]float64, numPoints)
	totalWeight := 0.0

	if config.NormalizePerSet {
		sumWeights := 0.0
		for _, w := range rawWeights {
			sumWeights += w
		}

		if sumWeights > 0 {
			for i, w := range rawWeights {
				weights[i] = w / sumWeights
				totalWeight += weights[i]
			}
		} else {
			equalWeight := 1.0 / float64(numPoints)
			for i := range weights {
				weights[i] = equalWeight
			}
			totalWeight = 1.0
		}
	} else {
		copy(weights, rawWeights)
		for _, w := range weights {
			totalWeight += w
		}
	}

	// Weight statistics
	avgWeight := totalWeight / float64(numPoints)
	minWeight := weights[0]
	maxWeight := weights[0]
	for _, w := range weights {
		if w < minWeight {
			minWeight = w
		}
		if w > maxWeight {
			maxWeight = w
		}
	}

	avgVega := 0.0
	if numPoints > 0 {
		avgVega = totalVega / float64(numPoints)
	}

	// Weighted average vega
	weightedAvgVega := 0.0
	for i, w := range weights {
		weightedAvgVega += w * rawWeights[i]
	}

	// Vega concentration
	vegaConcentration := 0.0
	if avgWeight > 0 {
		vegaConcentration = maxWeight / avgWeight
	}

	return CalibrationData{
		Strikes:     strikes,
		MarketIVs:   marketIVs,
		OptionTypes: optionTypes,
		Weights:     weights,

		SpotPrice:    spotPrice,
		Maturity:     maturity,
		RiskFreeRate: config.RiskFreeRate,

		NumPoints:   numPoints,
		TotalWeight: totalWeight,
		AvgWeight:   avgWeight,
		MinWeight:   minWeight,
		MaxWeight:   maxWeight,

		NumCalls:          numCalls,
		NumPuts:           numPuts,
		NumATM:            numATM,
		AvgVega:           avgVega,
		WeightedAvgVega:   weightedAvgVega,
		TotalVolumeUSD:    totalVolume,
		VegaConcentration: vegaConcentration,
	}, nil
}

// ValidateCalibrationData performs sanity checks
func ValidateCalibrationData(data CalibrationData) ([]string, error) {
	warnings := []string{}

	// Fatal errors
	if data.NumPoints == 0 {
		return warnings, fmt.Errorf("no calibration points")
	}
	if data.SpotPrice <= 0 {
		return warnings, fmt.Errorf("invalid spot: %.2f", data.SpotPrice)
	}
	if data.Maturity <= 0 {
		return warnings, fmt.Errorf("invalid maturity: %.4f", data.Maturity)
	}

	// Array length check
	if len(data.Strikes) != data.NumPoints ||
		len(data.MarketIVs) != data.NumPoints ||
		len(data.OptionTypes) != data.NumPoints ||
		len(data.Weights) != data.NumPoints {
		return warnings, fmt.Errorf("array length mismatch")
	}

	// NaN/Inf check
	for i := 0; i < data.NumPoints; i++ {
		if !IsFinite(data.Strikes[i]) {
			return warnings, fmt.Errorf("invalid strike at %d", i)
		}
		if !IsFinite(data.MarketIVs[i]) {
			return warnings, fmt.Errorf("invalid IV at %d", i)
		}
		if !IsFinite(data.Weights[i]) || data.Weights[i] < 0 {
			return warnings, fmt.Errorf("invalid weight at %d", i)
		}
	}

	// Quality warnings
	if data.NumCalls == data.NumPoints {
		warnings = append(warnings, "only calls - put wing unconstrained")
	}
	if data.NumPuts == data.NumPoints {
		warnings = append(warnings, "only puts - call wing unconstrained")
	}
	if data.NumATM == 0 {
		warnings = append(warnings, "no ATM options - weak anchor")
	}
	if data.NumPoints < 10 {
		warnings = append(warnings, fmt.Sprintf("only %d points - unstable fit", data.NumPoints))
	}

	// Imbalance check
	if data.NumCalls > 0 && data.NumPuts > 0 {
		ratio := float64(data.NumCalls) / float64(data.NumPuts)
		if ratio > 3.0 || ratio < 0.33 {
			warnings = append(warnings, fmt.Sprintf("imbalanced C/P ratio: %.2f", ratio))
		}
	}

	// Concentration check
	if data.VegaConcentration > 10.0 {
		warnings = append(warnings, fmt.Sprintf("high concentration: %.1fx", data.VegaConcentration))
	}

	// Normalization check
	if data.TotalWeight > 0 && math.Abs(data.TotalWeight-1.0) > 0.01 {
		warnings = append(warnings, fmt.Sprintf("weights not normalized: %.6f", data.TotalWeight))
	}

	return warnings, nil
}

// PrintCalibrationDataSummary prints diagnostics
func PrintCalibrationDataSummary(data CalibrationData, expiry string) {
	fmt.Printf("\n=== Calibration Data: %s ===\n", expiry)
	fmt.Printf("Points: %d (Calls: %d, Puts: %d, ATM: %d)\n",
		data.NumPoints, data.NumCalls, data.NumPuts, data.NumATM)
	fmt.Printf("Spot: $%.2f, Maturity: %.4f years (%.0f days)\n",
		data.SpotPrice, data.Maturity, data.Maturity*365.25)

	fmt.Printf("\nWeights:\n")
	fmt.Printf("  Total: %.6f\n", data.TotalWeight)
	fmt.Printf("  Range: %.6f - %.6f\n", data.MinWeight, data.MaxWeight)
	fmt.Printf("  Concentration: %.2fx\n", data.VegaConcentration)

	// Strike range
	minStrike, maxStrike := data.Strikes[0], data.Strikes[0]
	for _, k := range data.Strikes {
		if k < minStrike {
			minStrike = k
		}
		if k > maxStrike {
			maxStrike = k
		}
	}
	fmt.Printf("\nStrike range: $%.0f - $%.0f\n", minStrike, maxStrike)

	// IV range
	minIV, maxIV := data.MarketIVs[0], data.MarketIVs[0]
	avgIV := 0.0
	for _, iv := range data.MarketIVs {
		if iv < minIV {
			minIV = iv
		}
		if iv > maxIV {
			maxIV = iv
		}
		avgIV += iv
	}
	avgIV /= float64(data.NumPoints)
	fmt.Printf("IV range: %.1f%% - %.1f%% (avg: %.1f%%)\n",
		minIV*100, maxIV*100, avgIV*100)
}
