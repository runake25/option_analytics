package fetcher

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"time"
)

// TickerData represents Deribit ticker response
type TickerData struct {
	Timestamp      int64  `json:"timestamp"`
	State          string `json:"state"`
	InstrumentName string `json:"instrument_name"`

	// Stats
	Stats struct {
		VolumeUSD float64 `json:"volume_usd"` // Already in USD
	} `json:"stats"`

	// Greeks (no conversion needed)
	Greeks struct {
		Delta float64 `json:"delta"`
		Gamma float64 `json:"gamma"`
		Vega  float64 `json:"vega"`
		Theta float64 `json:"theta"`
		Rho   float64 `json:"rho"`
	} `json:"greeks"`

	// Prices (BTC units - need conversion)
	MarkPrice    float64 `json:"mark_price"`
	BestBidPrice float64 `json:"best_bid_price"`
	BestAskPrice float64 `json:"best_ask_price"`

	// IVs (percentages - need conversion to decimal)
	MarkIV float64 `json:"mark_iv"`
	BidIV  float64 `json:"bid_iv"`
	AskIV  float64 `json:"ask_iv"`

	// Underlying price (USD - no conversion)
	UnderlyingPrice float64 `json:"underlying_price"`

	OpenInterest float64 `json:"open_interest"`
}

type TickerResponse struct {
	Result TickerData `json:"result"`
}

// FetchTicker fetches detailed ticker data for a single instrument
func FetchTicker(instrumentName string) (*TickerData, error) {
	url := fmt.Sprintf("%s/public/ticker?instrument_name=%s", DeribitRESTURL, instrumentName)

	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Get(url)
	if err != nil {
		return nil, fmt.Errorf("failed to fetch ticker for %s: %w", instrumentName, err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		return nil, fmt.Errorf("ticker API returned status %d for %s: %s", resp.StatusCode, instrumentName, string(body))
	}

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("failed to read ticker response: %w", err)
	}

	var apiResp TickerResponse
	if err := json.Unmarshal(body, &apiResp); err != nil {
		return nil, fmt.Errorf("failed to decode ticker response: %w", err)
	}

	return &apiResp.Result, nil
}
