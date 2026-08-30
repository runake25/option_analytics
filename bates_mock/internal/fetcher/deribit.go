package fetcher

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"time"
)

const (
	DeribitRESTURL = "https://www.deribit.com/api/v2"
)

// BookSummaryItem represents a single option from book_summary API
type BookSummaryItem struct {
	InstrumentName  string  `json:"instrument_name"`
	VolumeUSD       float64 `json:"volume_usd"`
	OpenInterest    float64 `json:"open_interest"`
	MarkPrice       float64 `json:"mark_price"`       // In BTC/ETH units
	UnderlyingPrice float64 `json:"underlying_price"` // USD spot price
}

// BookSummaryResponse represents the API response
type BookSummaryResponse struct {
	Result []BookSummaryItem `json:"result"`
}

// FetchBookSummary fetches all options for a currency using get_book_summary_by_currency
// Returns: instrument_name, volume_usd, open_interest, mark_price, underlying_price
func FetchBookSummary(currency string) ([]BookSummaryItem, error) {
	url := fmt.Sprintf("%s/public/get_book_summary_by_currency?currency=%s&kind=option",
		DeribitRESTURL, currency)

	// Create HTTP client with timeout
	client := &http.Client{
		Timeout: 30 * time.Second,
	}

	resp, err := client.Get(url)
	if err != nil {
		return nil, fmt.Errorf("failed to fetch book summary: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		return nil, fmt.Errorf("API returned status %d: %s", resp.StatusCode, string(body))
	}

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("failed to read response body: %w", err)
	}

	var apiResp BookSummaryResponse
	if err := json.Unmarshal(body, &apiResp); err != nil {
		return nil, fmt.Errorf("failed to decode response: %w", err)
	}

	return apiResp.Result, nil
}

// FilterByVolume filters options by minimum volume in USD
func FilterByVolume(items []BookSummaryItem, minVolumeUSD float64) []BookSummaryItem {
	filtered := make([]BookSummaryItem, 0, len(items))
	for _, item := range items {
		if item.VolumeUSD >= minVolumeUSD {
			filtered = append(filtered, item)
		}
	}
	return filtered
}
