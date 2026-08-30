package api

import (
	"bates_mock/internal/fetcher"
	"bates_mock/internal/models"
	"bates_mock/internal/pricing"
	"bates_mock/internal/storage"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"strconv"
	"time"
)

// PriceOptionRequest represents the request body for pricing an option
type PriceOptionRequest struct {
	Strike     float64 `json:"strike"`
	Spot       float64 `json:"spot"`
	Expiry     string  `json:"expiry"`      // ISO date format or days
	OptionType string  `json:"option_type"` // "call" or "put"
	V0         float64 `json:"v0"`          // Initial variance
	Theta      float64 `json:"theta"`       // Long-term variance
	Kappa      float64 `json:"kappa"`       // Mean reversion speed
	Sigma      float64 `json:"sigma"`       // Vol of vol
	Rho        float64 `json:"rho"`         // Correlation
}

// PriceOptionResponse represents the response for option pricing
type PriceOptionResponse struct {
	Price      float64 `json:"price_usd"`
	Strike     float64 `json:"strike"`
	Spot       float64 `json:"spot"`
	T          float64 `json:"time_to_expiry_years"`
	OptionType string  `json:"option_type"`
	Parameters struct {
		V0    float64 `json:"v0"`
		Theta float64 `json:"theta"`
		Kappa float64 `json:"kappa"`
		Sigma float64 `json:"sigma"`
		Rho   float64 `json:"rho"`
	} `json:"parameters"`
}

// PriceOptionHandler handles POST /playground/price-option
func PriceOptionHandler(w http.ResponseWriter, r *http.Request) {
	var req PriceOptionRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, fmt.Sprintf("Invalid request body: %v", err), http.StatusBadRequest)
		return
	}

	// Validate inputs
	if req.Strike <= 0 || req.Spot <= 0 {
		http.Error(w, "Strike and spot must be positive", http.StatusBadRequest)
		return
	}

	if req.OptionType != "call" && req.OptionType != "put" {
		http.Error(w, "option_type must be 'call' or 'put'", http.StatusBadRequest)
		return
	}

	// Parse expiry (support both ISO date and days)
	var T float64
	if days, err := strconv.ParseFloat(req.Expiry, 64); err == nil {
		// Expiry is in days
		T = days / 365.25
	} else {
		// Try parsing as ISO date
		expiryTime, err := time.Parse("2006-01-02", req.Expiry)
		if err != nil {
			http.Error(w, "expiry must be days (e.g., '30') or ISO date (e.g., '2025-12-31')", http.StatusBadRequest)
			return
		}
		T = time.Until(expiryTime).Hours() / (24.0 * 365.25)
	}

	if T <= 0 {
		http.Error(w, "Option has expired", http.StatusBadRequest)
		return
	}

	// Build Heston parameters
	params := &models.HestonParameters{
		V0:    req.V0,
		Theta: req.Theta,
		Kappa: req.Kappa,
		Sigma: req.Sigma,
		Rho:   req.Rho,
	}

	// Validate parameters
	if !params.IsValid() {
		http.Error(w, "Invalid Heston parameters (out of bounds)", http.StatusBadRequest)
		return
	}

	// Price the option
	pricer := pricing.NewCOSPricer()
	var price float64
	riskFreeRate := 0.0 // Crypto: no risk-free rate

	if req.OptionType == "call" {
		price = pricer.PriceCall(req.Strike, req.Spot, T, riskFreeRate, params)
	} else {
		price = pricer.PricePut(req.Strike, req.Spot, T, riskFreeRate, params)
	}

	// Build response
	resp := PriceOptionResponse{
		Price:      price,
		Strike:     req.Strike,
		Spot:       req.Spot,
		T:          T,
		OptionType: req.OptionType,
	}
	resp.Parameters.V0 = params.V0
	resp.Parameters.Theta = params.Theta
	resp.Parameters.Kappa = params.Kappa
	resp.Parameters.Sigma = params.Sigma
	resp.Parameters.Rho = params.Rho

	log.Printf("[API] Priced %s option: strike=$%.2f, spot=$%.2f, T=%.4f years, price=$%.2f",
		req.OptionType, req.Strike, req.Spot, T, price)

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	json.NewEncoder(w).Encode(resp)
}

// FetchOptionsHandler handles GET /playground/fetch-options
func FetchOptionsHandler(w http.ResponseWriter, r *http.Request) {
	// Parse query parameters
	query := r.URL.Query()

	// Get underlying (default: BTC)
	underlying := query.Get("underlying")
	if underlying == "" {
		underlying = "BTC"
	}

	// Parse filters from query params
	filters := models.DefaultHestonFilters()

	if daysMin := query.Get("days_min"); daysMin != "" {
		if val, err := strconv.ParseFloat(daysMin, 64); err == nil {
			filters.DaysMin = val
		}
	}

	if daysMax := query.Get("days_max"); daysMax != "" {
		if val, err := strconv.ParseFloat(daysMax, 64); err == nil {
			filters.DaysMax = val
		}
	}

	if moneynessMin := query.Get("moneyness_min"); moneynessMin != "" {
		if val, err := strconv.ParseFloat(moneynessMin, 64); err == nil {
			filters.MoneynessMin = val
		}
	}

	if moneynessMax := query.Get("moneyness_max"); moneynessMax != "" {
		if val, err := strconv.ParseFloat(moneynessMax, 64); err == nil {
			filters.MoneynessMax = val
		}
	}

	if minVolume := query.Get("min_volume"); minVolume != "" {
		if val, err := strconv.ParseFloat(minVolume, 64); err == nil {
			filters.MinVolumeUSD = val
		}
	}

	if maxSpread := query.Get("max_spread_pct"); maxSpread != "" {
		if val, err := strconv.ParseFloat(maxSpread, 64); err == nil {
			filters.MaxSpreadPct = val
		}
	}

	log.Printf("[API] Fetching %s options with filters: days=[%.0f-%.0f], moneyness=[%.2f-%.2f], volume>=$%.0f, spread<%.1f%%",
		underlying, filters.DaysMin, filters.DaysMax, filters.MoneynessMin, filters.MoneynessMax, filters.MinVolumeUSD, filters.MaxSpreadPct)

	// Build portfolio
	portfolio, err := fetcher.BuildPortfolio(underlying, filters)
	if err != nil {
		http.Error(w, fmt.Sprintf("Failed to build portfolio: %v", err), http.StatusInternalServerError)
		return
	}

	// Create data directory if it doesn't exist
	if err := os.MkdirAll("data", 0755); err != nil {
		log.Printf("[WARN] Failed to create data directory: %v", err)
	}

	// Save to file
	filename := "data/portfolio.json"
	if err := storage.SavePortfolio(filename, portfolio); err != nil {
		log.Printf("[WARN] Failed to save portfolio: %v", err)
		// Continue anyway - don't fail the request
	}

	log.Printf("[API] Built portfolio: %d options, vol_regime=%s, spot=$%.2f",
		portfolio.TotalOptions, portfolio.VolRegime, portfolio.SpotPrice)

	// Return portfolio as JSON
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	json.NewEncoder(w).Encode(portfolio)
}
