package fetcher

import (
	"bates_mock/internal/models"
	"fmt"
	"sort"
	"time"
)

// BuildPortfolio fetches options from Deribit and applies professional-grade filters
// Returns a portfolio ready for calibration
func BuildPortfolio(currency string, filters models.PortfolioFilters) (*models.Portfolio, error) {
	// Step 1: Fetch all options from Deribit
	bookSummary, err := FetchBookSummary(currency)
	if err != nil {
		return nil, fmt.Errorf("failed to fetch book summary: %w", err)
	}

	// Step 2: Filter by volume (first pass - cheap filter)
	volumeFiltered := FilterByVolume(bookSummary, filters.MinVolumeUSD)

	if len(volumeFiltered) == 0 {
		return nil, fmt.Errorf("no options found with volume >= $%.0f", filters.MinVolumeUSD)
	}

	// Get spot price from first option
	spotPrice := volumeFiltered[0].UnderlyingPrice

	// Step 3: Parse and filter options
	options := make([]models.OptionData, 0, len(volumeFiltered))

	for _, item := range volumeFiltered {
		// Parse instrument name to get strike, expiry, option type
		parsed, err := ParseInstrumentName(item.InstrumentName)
		if err != nil {
			continue // Skip unparseable instruments
		}

		// Calculate days to expiry
		daysToExpiry := time.Until(parsed.Expiry).Hours() / 24.0

		// Filter by days to expiry
		if daysToExpiry < filters.DaysMin || daysToExpiry > filters.DaysMax {
			continue
		}

		// Calculate moneyness
		moneyness := parsed.Strike / spotPrice

		// Filter by moneyness
		if moneyness < filters.MoneynessMin || moneyness > filters.MoneynessMax {
			continue
		}

		// Fetch real ticker data (bid/ask, IVs, Greeks)
		ticker, err := FetchTicker(item.InstrumentName)
		if err != nil {
			continue // Skip if ticker fetch fails
		}

		// Convert prices to USD using underlying_price from ticker
		markPriceUSD := ConvertToUSD(ticker.MarkPrice, ticker.UnderlyingPrice)
		bidPriceUSD := ConvertToUSD(ticker.BestBidPrice, ticker.UnderlyingPrice)
		askPriceUSD := ConvertToUSD(ticker.BestAskPrice, ticker.UnderlyingPrice)

		// Calculate real bid-ask spread
		bidAskSpread := ComputeSpread(bidPriceUSD, askPriceUSD)

		// Filter by spread
		if bidAskSpread > filters.MaxSpreadPct/100.0 {
			continue
		}

		// Calculate weight (inverse of spread)
		weight := 1.0 / bidAskSpread

		option := models.OptionData{
			InstrumentName: item.InstrumentName,
			Strike:         parsed.Strike,
			Expiry:         parsed.Expiry,
			DaysToExpiry:   daysToExpiry,
			OptionType:     parsed.OptionType,

			// Prices (converted to USD)
			MarkPrice:       markPriceUSD,
			BidPrice:        bidPriceUSD,
			AskPrice:        askPriceUSD,
			UnderlyingPrice: ticker.UnderlyingPrice, // Already USD

			// IVs (converted to decimal)
			MarkIV: ConvertIVToDecimal(ticker.MarkIV),
			BidIV:  ConvertIVToDecimal(ticker.BidIV),
			AskIV:  ConvertIVToDecimal(ticker.AskIV),

			// Greeks (no conversion needed)
			Delta: ticker.Greeks.Delta,
			Gamma: ticker.Greeks.Gamma,
			Vega:  ticker.Greeks.Vega,
			Theta: ticker.Greeks.Theta,
			Rho:   ticker.Greeks.Rho,

			// Volume (use from ticker, already USD)
			VolumeUSD:    ticker.Stats.VolumeUSD,
			OpenInterest: ticker.OpenInterest,

			// Calculated fields
			BidAskSpread: bidAskSpread,
			Weight:       weight,
			Moneyness:    moneyness,
		}

		options = append(options, option)
	}

	if len(options) == 0 {
		return nil, fmt.Errorf("no options passed filters")
	}

	// Step 4: Sort by volume (descending) and take top N
	sort.Slice(options, func(i, j int) bool {
		return options[i].VolumeUSD > options[j].VolumeUSD
	})

	// Limit to target size
	if len(options) > filters.TargetSize {
		options = options[:filters.TargetSize]
	}

	// Step 5: Determine vol regime
	volRegime := DetermineVolRegime(options)

	portfolio := &models.Portfolio{
		FetchTime:    time.Now(),
		Underlying:   currency,
		SpotPrice:    spotPrice,
		VolRegime:    volRegime,
		TotalOptions: len(options),
		Options:      options,
	}

	return portfolio, nil
}

// ParsedInstrument represents parsed instrument name components
type ParsedInstrument struct {
	Underlying string
	Expiry     time.Time
	Strike     float64
	OptionType string // "call" or "put"
}

// ParseInstrumentName parses Deribit instrument name
// Format: BTC-31DEC25-100000-C
func ParseInstrumentName(name string) (*ParsedInstrument, error) {
	underlying, strike, expiration, optionType, err := ParseInstrumentNameSimple(name)
	if err != nil {
		return nil, err
	}

	expiryTime, err := ParseExpirationTime(expiration)
	if err != nil {
		return nil, err
	}

	return &ParsedInstrument{
		Underlying: underlying,
		Expiry:     expiryTime,
		Strike:     strike,
		OptionType: optionType,
	}, nil
}

// DetermineVolRegime determines if market is in low/medium/high vol regime
// Based on average ATM IV
func DetermineVolRegime(options []models.OptionData) string {
	if len(options) == 0 {
		return "unknown"
	}

	// Find ATM options (moneyness closest to 1.0)
	var atmIVs []float64
	for _, opt := range options {
		if opt.Moneyness >= 0.95 && opt.Moneyness <= 1.05 {
			if opt.MarkIV > 0 {
				atmIVs = append(atmIVs, opt.MarkIV)
			}
		}
	}

	if len(atmIVs) == 0 {
		return "unknown"
	}

	// Calculate average ATM IV
	var sum float64
	for _, iv := range atmIVs {
		sum += iv
	}
	avgATMIV := sum / float64(len(atmIVs))

	// Classify regime (in decimal format)
	if avgATMIV < 0.30 {
		return "low"
	} else if avgATMIV < 0.60 {
		return "medium"
	} else {
		return "high"
	}
}
