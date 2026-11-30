package deribit

import (
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/bytedance/sonic"
)

const (
	DeribitRESTURL = "https://www.deribit.com/api/v2"
)

// Global HTTP client with connection pooling (reused across all API calls)
var httpClient = &http.Client{
	Timeout: 10 * time.Second,
	Transport: &http.Transport{
		MaxIdleConns:        100,
		MaxIdleConnsPerHost: 10,
		IdleConnTimeout:     90 * time.Second,
	},
}

// Instrument represents a Deribit instrument
type Instrument struct {
	InstrumentName string  `json:"instrument_name"`
	Kind           string  `json:"kind"`
	ExpirationTime int64   `json:"expiration_timestamp"`
	OptionType     string  `json:"option_type"`
	Strike         float64 `json:"strike"`
	BaseCurrency   string  `json:"base_currency"`
}

// GetInstrumentsResponse represents the API response
type GetInstrumentsResponse struct {
	Result []Instrument `json:"result"`
}

// IndexPrice represents the current index price for a currency
type IndexPrice struct {
	IndexPrice float64 `json:"index_price"`
}

// GetIndexPriceResponse represents the index price API response
type GetIndexPriceResponse struct {
	Result IndexPrice `json:"result"`
}

// FetchInstruments fetches all instruments for a given currency and kind
// ✅ UPDATED: Now uses GetBookSummaryByCurrency which includes volume data
// This replaces the old get_instruments API call
func FetchInstruments(currency string, kind string) ([]Instrument, error) {
	// Use book_summary API which includes volume data
	bookSummaries, err := GetBookSummaryByCurrency(currency, kind)
	if err != nil {
		return nil, err
	}

	// Convert BookSummary to Instrument format for compatibility
	instruments := make([]Instrument, len(bookSummaries))
	for i, book := range bookSummaries {
		// Parse instrument name to extract metadata
		// Format: BTC-31OCT25-98000-C
		parts := parseInstrumentName(book.InstrumentName)

		instruments[i] = Instrument{
			InstrumentName: book.InstrumentName,
			Kind:           kind,
			ExpirationTime: parts.ExpirationTimestamp,
			OptionType:     parts.OptionType,
			Strike:         parts.Strike,
			BaseCurrency:   currency,
		}
	}

	return instruments, nil
}

// FetchInstrumentsWithVolume fetches instruments AND returns the book summary data
// This allows callers to access volume data for initial cache population
func FetchInstrumentsWithVolume(currency string, kind string) ([]Instrument, []BookSummary, error) {
	// Use book_summary API which includes volume data
	bookSummaries, err := GetBookSummaryByCurrency(currency, kind)
	if err != nil {
		return nil, nil, err
	}

	// Convert BookSummary to Instrument format for compatibility
	instruments := make([]Instrument, len(bookSummaries))
	for i, book := range bookSummaries {
		// Parse instrument name to extract metadata
		// Format: BTC-31OCT25-98000-C
		parts := parseInstrumentName(book.InstrumentName)

		instruments[i] = Instrument{
			InstrumentName: book.InstrumentName,
			Kind:           kind,
			ExpirationTime: parts.ExpirationTimestamp,
			OptionType:     parts.OptionType,
			Strike:         parts.Strike,
			BaseCurrency:   currency,
		}
	}

	return instruments, bookSummaries, nil
}

// parseInstrumentName extracts metadata from instrument name
// Format: BTC-31OCT25-98000-C
type InstrumentParts struct {
	ExpirationTimestamp int64
	Strike              float64
	OptionType          string
}

func parseInstrumentName(name string) InstrumentParts {
	parts := InstrumentParts{}

	// Split by dash: BTC-31OCT25-98000-C
	segments := strings.Split(name, "-")
	if len(segments) != 4 {
		return parts
	}

	// Parse expiration date (31OCT25)
	expirationStr := segments[1]
	if t, err := time.Parse("2Jan06", expirationStr); err == nil {
		// Options expire at 08:00 UTC
		expiration := time.Date(t.Year(), t.Month(), t.Day(), 8, 0, 0, 0, time.UTC)
		parts.ExpirationTimestamp = expiration.UnixMilli()
	}

	// Parse strike (98000)
	if strike, err := strconv.ParseFloat(segments[2], 64); err == nil {
		parts.Strike = strike
	}

	// Parse option type (C or P)
	optType := segments[3]
	if optType == "C" {
		parts.OptionType = "call"
	} else if optType == "P" {
		parts.OptionType = "put"
	}

	return parts
}

// FilterByExpiration filters instruments expiring within the specified months from now
func FilterByExpiration(instruments []Instrument, months int) []Instrument {
	now := time.Now()
	maxExpiry := now.AddDate(0, months, 0).Unix() * 1000 // Convert to milliseconds

	filtered := make([]Instrument, 0, len(instruments))
	for _, inst := range instruments {
		if inst.ExpirationTime <= maxExpiry {
			filtered = append(filtered, inst)
		}
	}

	return filtered
}

// GetIndexPrice fetches the current index (spot) price for a currency
func GetIndexPrice(currency string) (float64, error) {
	url := fmt.Sprintf("%s/public/get_index_price?index_name=%s_usd",
		DeribitRESTURL, strings.ToLower(currency))

	resp, err := httpClient.Get(url)
	if err != nil {
		return 0, fmt.Errorf("failed to fetch index price: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		return 0, fmt.Errorf("API returned status %d: %s", resp.StatusCode, string(body))
	}

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return 0, fmt.Errorf("failed to read response: %w", err)
	}

	var apiResp GetIndexPriceResponse
	if err := sonic.Unmarshal(body, &apiResp); err != nil {
		return 0, fmt.Errorf("failed to decode response: %w", err)
	}

	return apiResp.Result.IndexPrice, nil
}

// FilterByStrikeDistance filters instruments by strike distance from spot price
// maxDistancePct: maximum distance as percentage (e.g., 0.5 = 50% from spot)
func FilterByStrikeDistance(instruments []Instrument, spotPrice float64, maxDistancePct float64) []Instrument {
	if spotPrice <= 0 {
		return instruments // Can't filter without spot price
	}

	filtered := make([]Instrument, 0, len(instruments))
	for _, inst := range instruments {
		// Calculate distance from spot as percentage
		distance := (inst.Strike - spotPrice) / spotPrice
		if distance < 0 {
			distance = -distance // Absolute value
		}

		// Keep if within max distance
		if distance <= maxDistancePct {
			filtered = append(filtered, inst)
		}
	}

	return filtered
}

// GetInstrumentNames extracts instrument names from a list of instruments
func GetInstrumentNames(instruments []Instrument) []string {
	names := make([]string, len(instruments))
	for i, inst := range instruments {
		names[i] = inst.InstrumentName
	}
	return names
}

// BookSummary represents book summary data with volume information
// Reference: https://docs.deribit.com/#public-get_book_summary_by_currency
type BookSummary struct {
	InstrumentName  string  `json:"instrument_name"`
	VolumeUSD       float64 `json:"volume_usd"`    // 24h trading volume in USD
	OpenInterest    float64 `json:"open_interest"` // In BTC/ETH units
	BidPrice        float64 `json:"bid_price"`
	AskPrice        float64 `json:"ask_price"`
	MarkPrice       float64 `json:"mark_price"`
	MarkIV          float64 `json:"mark_iv"`
	LastPrice       float64 `json:"last_price"`
	Volume          float64 `json:"volume"` // 24h volume in contracts
	UnderlyingPrice float64 `json:"underlying_price"`
	// UnderlyingIndex is the future (or synthetic) the option is priced off.
	UnderlyingIndex string `json:"underlying_index"`
	// EstimatedDeliveryPrice is the spot index at the time of the snapshot.
	EstimatedDeliveryPrice float64 `json:"estimated_delivery_price"`
	CreationTimestamp      int64   `json:"creation_timestamp"`
}

// GetBookSummaryResponse represents the book summary API response
type GetBookSummaryResponse struct {
	Result []BookSummary `json:"result"`
}

// GetBookSummaryByCurrency fetches book summary with volume_usd for all options
// This provides 24h trading volume in USD and current open interest
// Should be called every ~250 seconds to keep volume data fresh
func GetBookSummaryByCurrency(currency string, kind string) ([]BookSummary, error) {
	url := fmt.Sprintf("%s/public/get_book_summary_by_currency?currency=%s&kind=%s",
		DeribitRESTURL, currency, kind)

	resp, err := httpClient.Get(url)
	if err != nil {
		return nil, fmt.Errorf("failed to fetch book summary: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		body, readErr := io.ReadAll(resp.Body)
		if readErr != nil {
			return nil, fmt.Errorf("API returned status %d (failed to read body: %w)", resp.StatusCode, readErr)
		}
		return nil, fmt.Errorf("API returned status %d: %s", resp.StatusCode, string(body))
	}

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("failed to read response: %w", err)
	}

	var apiResp GetBookSummaryResponse
	if err := sonic.Unmarshal(body, &apiResp); err != nil {
		return nil, fmt.Errorf("failed to decode response: %w", err)
	}

	return apiResp.Result, nil
}
