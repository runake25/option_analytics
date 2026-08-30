// File: internal/cache/bates_params_cache.go

package cache

import (
	"context"
	"crypto-options-analytics/internal/logger"
	"crypto-options-analytics/internal/types"
	"encoding/json"
	"fmt"
	"sync/atomic"
	"time"

	"github.com/redis/go-redis/v9"
	"go.uber.org/zap"
)

const (
	KeyBatesParamsBTC = "params:bates:BTC:latest"
	KeyBatesParamsETH = "params:bates:ETH:latest"
)

// BatesParamsCache is a lock-free, copy-on-write cache for Bates parameters
// OPTIMIZATION: Uses atomic.Pointer for zero-lock reads (<1ns overhead)
type BatesParamsCache struct {
	// Copy-on-write pointer (atomic access, no locks needed!)
	paramsBTC atomic.Pointer[types.BatesParameters]
	paramsETH atomic.Pointer[types.BatesParameters]

	// Expiry tracking (atomic int64 = unix nano)
	expireBTC atomic.Int64
	expireETH atomic.Int64

	// Status flags
	readyBTC atomic.Bool
	readyETH atomic.Bool

	// Redis client (for background refresh)
	redis  *redis.Client
	logger *zap.Logger
}

func NewBatesParamsCache(redis *redis.Client) *BatesParamsCache {
	cache := &BatesParamsCache{
		redis: redis,
	}

	// Initialize with defaults (non-blocking)
	defaultBTC := types.DefaultBatesParametersBTC()
	defaultETH := types.DefaultBatesParametersETH()
	cache.paramsBTC.Store(defaultBTC)
	cache.paramsETH.Store(defaultETH)

	return cache
}

// GetBTC returns BTC params (< 1ns, lock-free!)
func (c *BatesParamsCache) GetBTC() *types.BatesParameters {
	if !c.readyBTC.Load() || time.Now().UnixNano() > c.expireBTC.Load() {
		return nil
	}
	return c.paramsBTC.Load()
}

// GetETH returns ETH params (< 1ns, lock-free!)
func (c *BatesParamsCache) GetETH() *types.BatesParameters {
	if !c.readyETH.Load() || time.Now().UnixNano() > c.expireETH.Load() {
		return nil
	}
	return c.paramsETH.Load()
}

// IsReadyBTC checks if BTC params are loaded
func (c *BatesParamsCache) IsReadyBTC() bool {
	return c.readyBTC.Load() && time.Now().UnixNano() <= c.expireBTC.Load()
}

// IsReadyETH checks if ETH params are loaded
func (c *BatesParamsCache) IsReadyETH() bool {
	return c.readyETH.Load() && time.Now().UnixNano() <= c.expireETH.Load()
}

// RefreshFromRedis reloads params from Redis (background task)
func (c *BatesParamsCache) RefreshFromRedis() error {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	// Load BTC params
	dataBTC, errBTC := c.redis.Get(ctx, KeyBatesParamsBTC).Result()
	if errBTC == nil {
		var paramsBTC types.BatesParameters
		if err := json.Unmarshal([]byte(dataBTC), &paramsBTC); err == nil {
			// Validate before storing
			if err := paramsBTC.Validate(c.logger); err == nil {
				// Atomic swap (lock-free!)
				c.paramsBTC.Store(&paramsBTC)
				c.expireBTC.Store(time.Now().Add(4 * time.Hour).UnixNano())
				c.readyBTC.Store(true)

				logger.Info("Bates params loaded for BTC",
					zap.Float64("v0", paramsBTC.V0),
					zap.Float64("lambda", paramsBTC.Lambda),
				)
			} else {
				c.logger.Error("Invalid BTC Bates params", zap.Error(err))
			}
		}
	}

	// Load ETH params
	dataETH, errETH := c.redis.Get(ctx, KeyBatesParamsETH).Result()
	if errETH == nil {
		var paramsETH types.BatesParameters
		if err := json.Unmarshal([]byte(dataETH), &paramsETH); err == nil {
			if err := paramsETH.Validate(c.logger); err == nil {
				c.paramsETH.Store(&paramsETH)
				c.expireETH.Store(time.Now().Add(4 * time.Hour).UnixNano())
				c.readyETH.Store(true)

				c.logger.Info("Bates params loaded for ETH",
					zap.Float64("v0", paramsETH.V0),
					zap.Float64("lambda", paramsETH.Lambda),
				)
			} else {
				c.logger.Error("Invalid ETH Bates params", zap.Error(err))
			}
		}
	}

	if errBTC != nil && errETH != nil {
		return fmt.Errorf("failed to load any Bates params: BTC=%v, ETH=%v", errBTC, errETH)
	}

	return nil
}

// StartPeriodicRefresh starts background refresh (every 1 hour)
func (c *BatesParamsCache) StartPeriodicRefresh() {
	// Initial load (non-blocking)
	go c.RefreshFromRedis()

	// Periodic refresh
	ticker := time.NewTicker(1 * time.Hour)
	go func() {
		for range ticker.C {
			if err := c.RefreshFromRedis(); err != nil {
				c.logger.Warn("Bates params refresh failed", zap.Error(err))
			}
		}
	}()
}
