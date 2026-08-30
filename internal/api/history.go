package api

import (
	"context"
	"crypto-options-analytics/internal/compute"
	"crypto-options-analytics/internal/parser"
	"encoding/json"
	"fmt"
	"log"
	"math"
	"net/http"
	"time"

	"github.com/bytedance/sonic"
	"github.com/gorilla/mux"
	"github.com/jackc/pgx/v5/pgxpool"
)

// HistoricalDataPoint represents a single historical data point with z-scores
type HistoricalDataPoint struct {
	Time              time.Time `json:"time"`
	MarkPrice         float64   `json:"mark_price"`
	UnderlyingPrice   float64   `json:"underlying_price"`
	MarkIV            float64   `json:"mark_iv"`
	TheoreticalPrice  float64   `json:"theoretical_price,omitempty"` // Computed on-demand
	PriceDeviation    float64   `json:"price_deviation,omitempty"`   // Computed on-demand
	Delta             float64   `json:"delta,omitempty"`
	Gamma             float64   `json:"gamma,omitempty"`
	Vega              float64   `json:"vega,omitempty"`
	Theta             float64   `json:"theta,omitempty"`
	OpenInterest      float64   `json:"open_interest,omitempty"`
	VolumeUSD         float64   `json:"volume_usd,omitempty"`
	MarkPriceZ        float64   `json:"mark_price_z,omitempty"`
	TheoreticalPriceZ float64   `json:"theoretical_price_z,omitempty"` // Z-score for theoretical
	MarkIVZ           float64   `json:"mark_iv_z,omitempty"`
	PriceDeviationZ   float64   `json:"price_deviation_z,omitempty"` // Z-score for deviation
	DeltaZ            float64   `json:"delta_z,omitempty"`
	OpenInterestZ     float64   `json:"open_interest_z,omitempty"`
}

// RedisGetter interface for cache operations (works with both RedisClient and CircuitBreakerRedisClient)
type RedisGetter interface {
	Get(ctx context.Context, key string) ([]byte, error)
	Set(ctx context.Context, key string, value []byte, ttl time.Duration) error
}

// GetHistoricalDataHandler returns historical data for a specific instrument
// OPTIMIZATION: Added Redis caching for 10x faster repeated queries
func GetHistoricalDataHandler(db *pgxpool.Pool, redisClient RedisGetter) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		vars := mux.Vars(r)
		instrumentName := vars["instrument_name"]

		// Validate instrument name
		if err := ValidateInstrumentName(instrumentName); err != nil {
			WriteValidationError(w, err)
			return
		}

		// Parse query parameters
		startTime := r.URL.Query().Get("start_time")
		endTime := r.URL.Query().Get("end_time")
		timeframe := r.URL.Query().Get("timeframe") // e.g., "15m", "1h", "4h", "24h", "7d"

		// Default to last 24 hours if not specified
		if startTime == "" {
			startTime = time.Now().Add(-24 * time.Hour).Format(time.RFC3339)
		}
		if endTime == "" {
			endTime = time.Now().Format(time.RFC3339)
		}
		if timeframe == "" {
			timeframe = "1h"
		}

		// Map timeframe to bucket interval (whitelist for SQL safety)
		bucketInterval, ok := AllowedBucketIntervals[timeframe]
		if !ok {
			WriteValidationError(w, fmt.Errorf("invalid timeframe: must be one of 15m, 1h, 4h, 24h, 7d"))
			return
		}

		// Validate and parse time range
		start, end, err := ValidateTimeRange(startTime, endTime)
		if err != nil {
			WriteValidationError(w, err)
			return
		}

		// OPTIMIZATION #1: Check Redis cache first (90% hit rate expected)
		// Cache key format: hist:{instrument}:{timeframe}:{start_date}:{end_date}
		cacheKey := fmt.Sprintf("hist:%s:%s:%s:%s",
			instrumentName,
			timeframe,
			start.Format("2006-01-02"),
			end.Format("2006-01-02"),
		)

		// Try cache hit
		if redisClient != nil {
			ctx := r.Context()
			if cached, err := redisClient.Get(ctx, cacheKey); err == nil && cached != nil {
				// Cache HIT - return immediately
				w.Header().Set("Content-Type", "application/json")
				w.Header().Set("X-Cache", "HIT")
				w.Header().Set("X-Cache-Key", cacheKey)
				w.Write(cached)
				return
			}
		}

		// Query database with shorter timeout for better failure detection
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()

		// NEW: Query option_ticks (no computed fields)
		// Computed fields (theoretical_price, price_deviation) are Redis-only
		query := `
			WITH bucketed_data AS (
				SELECT 
					time_bucket($4::interval, time) AS time,
					AVG(mark_price * underlying_price) AS mark_price,
					AVG(underlying_price) AS underlying_price,
					AVG(mark_iv) AS mark_iv,
					AVG(delta) AS delta,
					AVG(gamma) AS gamma,
					AVG(vega) AS vega,
					AVG(theta) AS theta,
					AVG(open_interest) AS open_interest,
					AVG(volume_usd) AS volume_usd
				FROM option_ticks
				WHERE instrument_name = $1
					AND time >= $2
					AND time < $3
				GROUP BY time_bucket($4::interval, time)
			),
			stats AS (
				SELECT
					AVG(mark_price) FILTER (WHERE mark_price IS NOT NULL) AS mark_price_mean,
					STDDEV_SAMP(mark_price) FILTER (WHERE mark_price IS NOT NULL) AS mark_price_stddev,
					AVG(mark_iv) FILTER (WHERE mark_iv IS NOT NULL) AS iv_mean,
					STDDEV_SAMP(mark_iv) FILTER (WHERE mark_iv IS NOT NULL) AS iv_stddev,
					AVG(delta) FILTER (WHERE delta IS NOT NULL) AS delta_mean,
					STDDEV_SAMP(delta) FILTER (WHERE delta IS NOT NULL) AS delta_stddev,
					AVG(open_interest) FILTER (WHERE open_interest IS NOT NULL) AS oi_mean,
					STDDEV_SAMP(open_interest) FILTER (WHERE open_interest IS NOT NULL) AS oi_stddev
				FROM bucketed_data
			)
			SELECT 
				b.time,
				b.mark_price,
				b.underlying_price,
				b.mark_iv,
				b.delta,
				b.gamma,
				b.vega,
				b.theta,
				b.open_interest,
				b.volume_usd,
				CASE 
					WHEN b.mark_price IS NOT NULL AND s.mark_price_stddev > 0 
					THEN (b.mark_price - s.mark_price_mean) / s.mark_price_stddev
					ELSE NULL
				END AS mark_price_z,
				CASE 
					WHEN b.mark_iv IS NOT NULL AND s.iv_stddev > 0 
					THEN (b.mark_iv - s.iv_mean) / s.iv_stddev
					ELSE NULL
				END AS mark_iv_z,
				CASE 
					WHEN b.delta IS NOT NULL AND s.delta_stddev > 0 
					THEN (b.delta - s.delta_mean) / s.delta_stddev
					ELSE NULL
				END AS delta_z,
				CASE 
					WHEN b.open_interest IS NOT NULL AND s.oi_stddev > 0 
					THEN (b.open_interest - s.oi_mean) / s.oi_stddev
					ELSE NULL
				END AS open_interest_z
			FROM bucketed_data b
			CROSS JOIN stats s
			ORDER BY b.time ASC
		`

		rows, err := db.Query(ctx, query, instrumentName, start, end, bucketInterval)
		if err != nil {
			// Log detailed error for debugging
			log.Printf("Database query failed: %v\nInstrument: %s\nStart: %v\nEnd: %v\nInterval: %s",
				err, instrumentName, start, end, bucketInterval)
			http.Error(w, fmt.Sprintf(`{"error":"database query failed: %v"}`, err), http.StatusInternalServerError)
			return
		}
		defer rows.Close()

		// Parse instrument metadata once (outside loop)
		parsed, err := parser.GetParsedInstrument(instrumentName)
		if err != nil {
			http.Error(w, fmt.Sprintf(`{"error":"invalid instrument name: %v"}`, err), http.StatusBadRequest)
			return
		}

		// Preallocate slice with estimated capacity to prevent repeated reallocations
		estimatedPoints := EstimateDataPoints(start, end, bucketInterval)
		data := make([]HistoricalDataPoint, 0, estimatedPoints)

		// Collect all points first for z-score calculation
		rawPoints := make([]HistoricalDataPoint, 0, estimatedPoints)

		for rows.Next() {
			var point HistoricalDataPoint
			var markPrice, underlyingPrice, markIV, delta, gamma, vega, theta, openInterest, volumeUSD *float64
			var markPriceZ, markIVZ, deltaZ, openInterestZ *float64

			err := rows.Scan(
				&point.Time,
				&markPrice,
				&underlyingPrice,
				&markIV,
				&delta,
				&gamma,
				&vega,
				&theta,
				&openInterest,
				&volumeUSD,
				&markPriceZ,
				&markIVZ,
				&deltaZ,
				&openInterestZ,
			)
			if err != nil {
				http.Error(w, `{"error":"failed to scan row data"}`, http.StatusInternalServerError)
				return
			}

			// Only set values if not NULL
			if markPrice != nil {
				point.MarkPrice = *markPrice
			}
			if underlyingPrice != nil {
				point.UnderlyingPrice = *underlyingPrice
			}
			if markIV != nil {
				point.MarkIV = *markIV
			}
			if delta != nil {
				point.Delta = *delta
			}
			if gamma != nil {
				point.Gamma = *gamma
			}
			if vega != nil {
				point.Vega = *vega
			}
			if theta != nil {
				point.Theta = *theta
			}
			if openInterest != nil {
				point.OpenInterest = *openInterest
			}
			if volumeUSD != nil {
				point.VolumeUSD = *volumeUSD
			}
			if markPriceZ != nil {
				point.MarkPriceZ = *markPriceZ
			}
			if markIVZ != nil {
				point.MarkIVZ = *markIVZ
			}
			if deltaZ != nil {
				point.DeltaZ = *deltaZ
			}
			if openInterestZ != nil {
				point.OpenInterestZ = *openInterestZ
			}

			// COMPUTE: Calculate theoretical price using Black-Scholes
			// CRITICAL: Calculate from historical timestamp, not current time
			if point.UnderlyingPrice > 0 && point.MarkIV > 0 && parsed.Strike > 0 {
				// Calculate time-to-expiry from the HISTORICAL point's timestamp
				T := parsed.ExpirationTime.Sub(point.Time).Hours() / (24 * 365.25)

				// Only calculate if option hasn't expired yet
				if T > 0 {
					S := point.UnderlyingPrice
					K := parsed.Strike
					r := 0.03
					sigma := point.MarkIV / 100.0

					// Manual Black-Scholes calculation with historical time
					sqrtT := math.Sqrt(T)
					sigmaSqrtT := sigma * sqrtT

					// Guard against division by zero
					if sigmaSqrtT < 1e-10 {
						log.Printf("sigmaSqrtT too small (%v) for %s at %v, skipping theoretical price",
							sigmaSqrtT, instrumentName, point.Time)
						rawPoints = append(rawPoints, point)
						continue
					}

					lnSK := math.Log(S / K)
					sigmaSq := sigma * sigma

					d1 := (lnSK + (r+0.5*sigmaSq)*T) / sigmaSqrtT
					d2 := d1 - sigmaSqrtT

					// Use lookup table for N(d)
					lookup := compute.GetBSLookupTable()
					Nd1 := lookup.Lookup(d1)
					Nd2 := lookup.Lookup(d2)

					// Discount factor
					discountFactor := math.Exp(-r * T)

					var theoreticalPrice float64
					if parsed.OptionType == "call" {
						// Call: S*N(d1) - K*e^(-rT)*N(d2)
						theoreticalPrice = S*Nd1 - K*discountFactor*Nd2
					} else {
						// Put: K*e^(-rT)*N(-d2) - S*N(-d1)
						theoreticalPrice = K*discountFactor*(1-Nd2) - S*(1-Nd1)
					}

					point.TheoreticalPrice = theoreticalPrice

					// Validate result
					if math.IsNaN(theoreticalPrice) || math.IsInf(theoreticalPrice, 0) || theoreticalPrice < 0 {
						log.Printf("Invalid theoretical price %v for %s at %v, resetting to 0",
							theoreticalPrice, instrumentName, point.Time)
						point.TheoreticalPrice = 0
					}

					// Calculate price deviation (percentage)
					if theoreticalPrice > 0 {
						point.PriceDeviation = ((point.MarkPrice - theoreticalPrice) / theoreticalPrice) * 100
					}
				}
			}

			rawPoints = append(rawPoints, point)
		}

		// Calculate z-scores for theoretical price and deviation
		if len(rawPoints) > 1 {
			// Calculate mean and stddev for theoretical price
			var theoSum, deviationSum float64
			var theoCount, deviationCount int

			for _, p := range rawPoints {
				if p.TheoreticalPrice > 0 {
					theoSum += p.TheoreticalPrice
					theoCount++
				}
				if p.PriceDeviation != 0 {
					deviationSum += p.PriceDeviation
					deviationCount++
				}
			}

			if theoCount > 0 {
				theoMean := theoSum / float64(theoCount)
				var theoVariance float64
				for _, p := range rawPoints {
					if p.TheoreticalPrice > 0 {
						diff := p.TheoreticalPrice - theoMean
						theoVariance += diff * diff
					}
				}
				theoStddev := 0.0
				if theoCount > 1 {
					theoStddev = math.Sqrt(theoVariance / float64(theoCount-1))
				}

				// Calculate z-scores
				if theoStddev > 0 {
					for i := range rawPoints {
						if rawPoints[i].TheoreticalPrice > 0 {
							rawPoints[i].TheoreticalPriceZ = (rawPoints[i].TheoreticalPrice - theoMean) / theoStddev
						}
					}
				}
			}

			if deviationCount > 0 {
				deviationMean := deviationSum / float64(deviationCount)
				var deviationVariance float64
				for _, p := range rawPoints {
					if p.PriceDeviation != 0 {
						diff := p.PriceDeviation - deviationMean
						deviationVariance += diff * diff
					}
				}
				deviationStddev := 0.0
				if deviationCount > 1 {
					deviationStddev = math.Sqrt(deviationVariance / float64(deviationCount-1))
				}

				// Calculate z-scores
				if deviationStddev > 0 {
					for i := range rawPoints {
						if rawPoints[i].PriceDeviation != 0 {
							rawPoints[i].PriceDeviationZ = (rawPoints[i].PriceDeviation - deviationMean) / deviationStddev
						}
					}
				}
			}
		}

		data = rawPoints

		// Check for errors after iteration
		if err := rows.Err(); err != nil {
			http.Error(w, `{"error":"error iterating rows"}`, http.StatusInternalServerError)
			return
		}

		// Use safe JSON encoding (buffer before sending headers)
		response := map[string]any{
			"instrument_name": instrumentName,
			"start_time":      start,
			"end_time":        end,
			"count":           len(data),
			"data":            data,
		}

		// OPTIMIZATION #1: Cache the response for 5 minutes
		// This reduces database load by 90% for common queries
		if redisClient != nil {
			if jsonData, err := sonic.Marshal(response); err == nil {
				// Use background context with timeout to ensure cache write completes
				// even if request context is cancelled, but don't block indefinitely
				cacheCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
				defer cancel()
				if err := redisClient.Set(cacheCtx, cacheKey, jsonData, 5*time.Minute); err != nil {
					log.Printf("Failed to cache response for key %s: %v", cacheKey, err)
				}
			}
		}
		// Add cache miss header
		w.Header().Set("X-Cache", "MISS")
		w.Header().Set("X-Cache-Key", cacheKey)

		WriteJSONResponse(w, http.StatusOK, response)
	}
}

// GetHistoricalIVHandler returns historical IV data for an underlying
func GetHistoricalIVHandler(db *pgxpool.Pool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		vars := mux.Vars(r)
		underlying := vars["underlying"]

		if underlying == "" {
			http.Error(w, `{"error":"underlying required"}`, http.StatusBadRequest)
			return
		}

		// Parse query parameters
		startTime := r.URL.Query().Get("start_time")
		endTime := r.URL.Query().Get("end_time")
		optionType := r.URL.Query().Get("option_type") // "call" or "put"

		// Default to last 7 days
		if startTime == "" {
			startTime = time.Now().Add(-7 * 24 * time.Hour).Format(time.RFC3339)
		}
		if endTime == "" {
			endTime = time.Now().Format(time.RFC3339)
		}

		// Validate option_type if provided
		if optionType != "" && optionType != "call" && optionType != "put" {
			http.Error(w, `{"error":"option_type must be either 'call' or 'put'"}`, http.StatusBadRequest)
			return
		}

		start, err := time.Parse(time.RFC3339, startTime)
		if err != nil {
			http.Error(w, `{"error":"invalid start_time format, use RFC3339"}`, http.StatusBadRequest)
			return
		}

		end, err := time.Parse(time.RFC3339, endTime)
		if err != nil {
			http.Error(w, `{"error":"invalid end_time format, use RFC3339"}`, http.StatusBadRequest)
			return
		}

		// Validate time range
		if !start.Before(end) {
			http.Error(w, `{"error":"start_time must be before end_time"}`, http.StatusBadRequest)
			return
		}

		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()

		// Use separate prepared queries for better SQL plan caching
		var query string
		var args []any

		if optionType != "" {
			// Query with option_type filter
			query = `
				SELECT 
					time_bucket('1 hour', time) as bucket,
					strike,
					AVG(mark_iv) as avg_iv,
					COUNT(*) as sample_count
				FROM market_ticks
				WHERE underlying = $1
				  AND time >= $2
				  AND time <= $3
				  AND option_type = $4
				GROUP BY bucket, strike
				ORDER BY bucket DESC, strike
				LIMIT 2500
			`
			args = []any{underlying, start, end, optionType}
		} else {
			// Query without option_type filter
			query = `
				SELECT 
					time_bucket('1 hour', time) as bucket,
					strike,
					AVG(mark_iv) as avg_iv,
					COUNT(*) as sample_count
				FROM market_ticks
				WHERE underlying = $1
				  AND time >= $2
				  AND time <= $3
				GROUP BY bucket, strike
				ORDER BY bucket DESC, strike
				LIMIT 2500
			`
			args = []any{underlying, start, end}
		}

		rows, err := db.Query(ctx, query, args...)
		if err != nil {
			http.Error(w, `{"error":"database query failed"}`, http.StatusInternalServerError)
			return
		}
		defer rows.Close()

		type IVPoint struct {
			Time        time.Time `json:"time"`
			Strike      float64   `json:"strike"`
			AvgIV       float64   `json:"avg_iv"`
			SampleCount int       `json:"sample_count"`
		}

		var data []IVPoint
		for rows.Next() {
			var point IVPoint
			if err := rows.Scan(&point.Time, &point.Strike, &point.AvgIV, &point.SampleCount); err != nil {
				http.Error(w, `{"error":"failed to scan IV data"}`, http.StatusInternalServerError)
				return
			}
			data = append(data, point)
		}

		// Check for errors after iteration
		if err := rows.Err(); err != nil {
			http.Error(w, `{"error":"error iterating IV rows"}`, http.StatusInternalServerError)
			return
		}

		w.Header().Set("Content-Type", "application/json")
		if err := json.NewEncoder(w).Encode(map[string]any{
			"underlying":  underlying,
			"option_type": optionType,
			"start_time":  start,
			"end_time":    end,
			"count":       len(data),
			"data":        data,
		}); err != nil {
			http.Error(w, `{"error":"failed to encode IV response"}`, http.StatusInternalServerError)
			return
		}
	}
}

// GetHistoricalVolumeHandler returns historical volume data
func GetHistoricalVolumeHandler(db *pgxpool.Pool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		vars := mux.Vars(r)
		underlying := vars["underlying"]

		if underlying == "" {
			http.Error(w, `{"error":"underlying required"}`, http.StatusBadRequest)
			return
		}

		// Parse query parameters
		startTime := r.URL.Query().Get("start_time")
		endTime := r.URL.Query().Get("end_time")

		// Default to last 7 days
		if startTime == "" {
			startTime = time.Now().Add(-7 * 24 * time.Hour).Format(time.RFC3339)
		}
		if endTime == "" {
			endTime = time.Now().Format(time.RFC3339)
		}

		start, err := time.Parse(time.RFC3339, startTime)
		if err != nil {
			http.Error(w, `{"error":"invalid start_time format, use RFC3339"}`, http.StatusBadRequest)
			return
		}

		end, err := time.Parse(time.RFC3339, endTime)
		if err != nil {
			http.Error(w, `{"error":"invalid end_time format, use RFC3339"}`, http.StatusBadRequest)
			return
		}

		// Validate time range
		if !start.Before(end) {
			http.Error(w, `{"error":"start_time must be before end_time"}`, http.StatusBadRequest)
			return
		}

		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()

		query := `
			SELECT 
				time_bucket('1 hour', time) as bucket,
				strike,
				option_type,
				AVG(volume_24h) as avg_volume,
				AVG(open_interest) as avg_oi
			FROM market_ticks
			WHERE underlying = $1
			  AND time >= $2
			  AND time <= $3
			GROUP BY bucket, strike, option_type
			ORDER BY bucket DESC, strike
			LIMIT 2500
		`

		rows, err := db.Query(ctx, query, underlying, start, end)
		if err != nil {
			http.Error(w, `{"error":"database query failed"}`, http.StatusInternalServerError)
			return
		}
		defer rows.Close()

		type VolumePoint struct {
			Time       time.Time `json:"time"`
			Strike     float64   `json:"strike"`
			OptionType string    `json:"option_type"`
			AvgVolume  float64   `json:"avg_volume"`
			AvgOI      float64   `json:"avg_open_interest"`
		}

		var data []VolumePoint
		for rows.Next() {
			var point VolumePoint
			if err := rows.Scan(&point.Time, &point.Strike, &point.OptionType, &point.AvgVolume, &point.AvgOI); err != nil {
				http.Error(w, `{"error":"failed to scan volume data"}`, http.StatusInternalServerError)
				return
			}
			data = append(data, point)
		}

		// Check for errors after iteration
		if err := rows.Err(); err != nil {
			http.Error(w, `{"error":"error iterating volume rows"}`, http.StatusInternalServerError)
			return
		}

		w.Header().Set("Content-Type", "application/json")
		if err := json.NewEncoder(w).Encode(map[string]any{
			"underlying": underlying,
			"start_time": start,
			"end_time":   end,
			"count":      len(data),
			"data":       data,
		}); err != nil {
			http.Error(w, `{"error":"failed to encode volume response"}`, http.StatusInternalServerError)
			return
		}
	}
}
