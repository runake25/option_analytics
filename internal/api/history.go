package api

import (
	"context"
	"crypto-options-analytics/internal/compute"
	"crypto-options-analytics/internal/parser"
	"fmt"
	"log"
	"math"
	"net/http"
	"time"

	"github.com/bytedance/sonic"
	"github.com/gorilla/mux"
	"github.com/jackc/pgx/v5/pgxpool"
)

// HistoricalDataPoint represents a single historical data point with z-scores.
// Optional columns are pointers: nil (NULL, or not finite) is omitted, while a real 0 is sent as 0.
type HistoricalDataPoint struct {
	Time              time.Time `json:"time"`
	MarkPrice         float64   `json:"mark_price"`
	UnderlyingPrice   float64   `json:"underlying_price"`
	MarkIV            float64   `json:"mark_iv"`
	TheoreticalPrice  float64   `json:"theoretical_price,omitempty"` // Computed on-demand
	PriceDeviation    float64   `json:"price_deviation,omitempty"`   // Computed on-demand
	Delta             *float64  `json:"delta,omitempty"`
	Gamma             *float64  `json:"gamma,omitempty"`
	Vega              *float64  `json:"vega,omitempty"`
	Theta             *float64  `json:"theta,omitempty"`
	OpenInterest      *float64  `json:"open_interest,omitempty"`
	VolumeUSD         *float64  `json:"volume_usd,omitempty"`
	MarkPriceZ        *float64  `json:"mark_price_z,omitempty"`
	TheoreticalPriceZ *float64  `json:"theoretical_price_z,omitempty"` // Z-score for theoretical
	MarkIVZ           *float64  `json:"mark_iv_z,omitempty"`
	PriceDeviationZ   *float64  `json:"price_deviation_z,omitempty"` // Z-score for deviation
	DeltaZ            *float64  `json:"delta_z,omitempty"`
	OpenInterestZ     *float64  `json:"open_interest_z,omitempty"`
}

// RedisGetter interface for cache operations (works with both RedisClient and CircuitBreakerRedisClient)
type RedisGetter interface {
	Get(ctx context.Context, key string) ([]byte, error)
	Set(ctx context.Context, key string, value []byte, ttl time.Duration) error
}

type historySource struct {
	relation string
	timeCol  string
	bucket   string        // SQL interval passed to time_bucket
	step     time.Duration // the same bucket as a Duration, used for cache alignment and TTL
}

const (
	historyMinCacheTTL = 10 * time.Second
	historyMaxCacheTTL = 5 * time.Minute
)

// alignHistoryWindow floors start and end to the source's bucket size (on unix
// seconds, so it is independent of the time zone the client used). Requests that
// fall in the same bucket share one window, and a new bucket yields a new one.
func alignHistoryWindow(step time.Duration, start, end time.Time) (time.Time, time.Time) {
	return floorToStep(start, step), floorToStep(end, step)
}

func floorToStep(t time.Time, step time.Duration) time.Time {
	secs := int64(step / time.Second)
	if secs <= 0 {
		return t.Truncate(time.Second)
	}
	u := t.Unix()
	r := u % secs
	if r < 0 {
		r += secs
	}
	return time.Unix(u-r, 0).UTC()
}

// historyCacheKey identifies a response by instrument, timeframe and the
// bucket-aligned window (not the calendar day), so a cached body always
// describes the window that was asked for, to within one bucket.
func historyCacheKey(instrument, timeframe string, alignedStart, alignedEnd time.Time) string {
	return fmt.Sprintf("hist:%s:%s:%d:%d", instrument, timeframe, alignedStart.Unix(), alignedEnd.Unix())
}

// historyCacheTTL keeps a cached response for about one bucket, so short
// timeframes stay near-live while long ones are cached cheaply.
func historyCacheTTL(step time.Duration) time.Duration {
	switch {
	case step < historyMinCacheTTL:
		return historyMinCacheTTL
	case step > historyMaxCacheTTL:
		return historyMaxCacheTTL
	}
	return step
}

// historySources maps each whitelisted timeframe to a relation whose retention covers it.
// option_ticks keeps 2d, option_1min 30d, option_15min 365d, option_1hour 365d (scripts/02, 03).
var historySources = map[string]historySource{
	"15m": {"option_ticks", "time", "30 seconds", 30 * time.Second},
	"1h":  {"option_ticks", "time", "1 minute", time.Minute},
	"4h":  {"option_1min", "bucket", "5 minutes", 5 * time.Minute},
	"24h": {"option_15min", "bucket", "15 minutes", 15 * time.Minute},
	"7d":  {"option_1hour", "bucket", "1 hour", time.Hour},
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
		src, ok := historySources[timeframe]
		if !ok {
			WriteValidationError(w, fmt.Errorf("invalid timeframe: must be one of 15m, 1h, 4h, 24h, 7d"))
			return
		}
		bucketInterval := src.bucket

		// A name that cannot parse is a 400 decided locally, before any database work.
		parsed, err := parser.GetParsedInstrument(instrumentName)
		if err != nil {
			WriteJSONError(w, http.StatusBadRequest, "invalid instrument name")
			return
		}

		// Validate and parse time range
		start, end, err := ValidateTimeRange(startTime, endTime)
		if err != nil {
			WriteValidationError(w, err)
			return
		}

		// Align the window to the timeframe's bucket. The cache key, the query's
		// start and the reported start_time/end_time all use this aligned window, so
		// a cached body never describes a different window than the one requested.
		// The query's end stays exact so the in-progress bucket is still returned.
		alignedStart, alignedEnd := alignHistoryWindow(src.step, start, end)
		start = alignedStart

		// OPTIMIZATION #1: Check Redis cache first
		// Cache key format: hist:{instrument}:{timeframe}:{start_unix}:{end_unix}
		cacheKey := historyCacheKey(instrumentName, timeframe, alignedStart, alignedEnd)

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

		query := fmt.Sprintf(`
			WITH bucketed_data AS (
				SELECT 
					time_bucket($4::interval, %[2]s) AS time,
					AVG(mark_price * underlying_price) AS mark_price,
					AVG(underlying_price) AS underlying_price,
					AVG(mark_iv) AS mark_iv,
					AVG(delta) AS delta,
					AVG(gamma) AS gamma,
					AVG(vega) AS vega,
					AVG(theta) AS theta,
					AVG(open_interest) AS open_interest,
					AVG(volume_usd) AS volume_usd
				FROM %[1]s
				WHERE instrument_name = $1
					AND %[2]s >= $2
					AND %[2]s < $3
				GROUP BY time_bucket($4::interval, %[2]s)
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
		`, src.relation, src.timeCol)

		rows, err := db.Query(ctx, query, instrumentName, start, end, bucketInterval)
		if err != nil {
			// Log detailed error for debugging
			log.Printf("Database query failed: %v\nInstrument: %s\nStart: %v\nEnd: %v\nInterval: %s",
				err, instrumentName, start, end, bucketInterval)
			WriteJSONError(w, http.StatusInternalServerError, "database query failed")
			return
		}
		defer rows.Close()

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
				WriteJSONError(w, http.StatusInternalServerError, "failed to scan row data")
				return
			}

			// NULL and non-finite values (REAL can store NaN and AVG propagates it, which JSON cannot carry)
			// leave the field unset.
			point.MarkPrice = finiteOrZero(markPrice)
			point.UnderlyingPrice = finiteOrZero(underlyingPrice)
			point.MarkIV = finiteOrZero(markIV)
			point.Delta = finiteOrNil(delta)
			point.Gamma = finiteOrNil(gamma)
			point.Vega = finiteOrNil(vega)
			point.Theta = finiteOrNil(theta)
			point.OpenInterest = finiteOrNil(openInterest)
			point.VolumeUSD = finiteOrNil(volumeUSD)
			point.MarkPriceZ = finiteOrNil(markPriceZ)
			point.MarkIVZ = finiteOrNil(markIVZ)
			point.DeltaZ = finiteOrNil(deltaZ)
			point.OpenInterestZ = finiteOrNil(openInterestZ)

			// COMPUTE: Calculate theoretical price using Black-Scholes
			// CRITICAL: Calculate from historical timestamp, not current time
			if point.UnderlyingPrice > 0 && point.MarkIV > 0 && parsed.Strike > 0 {
				// Calculate time-to-expiry from the HISTORICAL point's timestamp
				T := parsed.ExpirationTime.Sub(point.Time).Hours() / (24 * 365) // Deribit's 365-day year, as in state, model and compute

				// Only calculate if option hasn't expired yet
				if T > 0 {
					S := point.UnderlyingPrice
					K := parsed.Strike
					r := 0.0 // Deribit prices off the forward with no discounting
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
							z := (rawPoints[i].TheoreticalPrice - theoMean) / theoStddev
							rawPoints[i].TheoreticalPriceZ = &z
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
							z := (rawPoints[i].PriceDeviation - deviationMean) / deviationStddev
							rawPoints[i].PriceDeviationZ = &z
						}
					}
				}
			}
		}

		data = rawPoints

		// Check for errors after iteration
		if err := rows.Err(); err != nil {
			WriteJSONError(w, http.StatusInternalServerError, "error iterating rows")
			return
		}

		// Use safe JSON encoding (buffer before sending headers)
		response := map[string]any{
			"instrument_name": instrumentName,
			"start_time":      alignedStart,
			"end_time":        alignedEnd,
			"count":           len(data),
			"data":            data,
		}

		// OPTIMIZATION #1: Cache the response for about one bucket (10s..5min)
		if redisClient != nil {
			if jsonData, err := sonic.Marshal(response); err == nil {
				// Use background context with timeout to ensure cache write completes
				// even if request context is cancelled, but don't block indefinitely
				cacheCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
				defer cancel()
				if err := redisClient.Set(cacheCtx, cacheKey, jsonData, historyCacheTTL(src.step)); err != nil {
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
