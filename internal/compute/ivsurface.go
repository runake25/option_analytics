package compute

import (
	"fmt"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"crypto-options-analytics/internal/logger"
	"crypto-options-analytics/internal/types"

	"go.uber.org/zap"
)

// OPTIMIZATION #5: sync.Pool for temporary map allocations
var (
	strikeSetPool = sync.Pool{
		New: func() any {
			return make(map[float64]bool, 50)
		},
	}
	expirySetPool = sync.Pool{
		New: func() any {
			return make(map[time.Time]bool, 10)
		},
	}
)

// IVSurface represents an implied volatility surface for a single underlying
type IVSurface struct {
	mu sync.RWMutex

	Underlying string
	SpotPrice  float64

	// IV grids: strike -> expiration -> IV
	CallIV map[float64]map[time.Time]float64
	PutIV  map[float64]map[time.Time]float64

	// Sorted axes for efficient queries
	Strikes     []float64
	Expirations []time.Time

	// Fast lookup sets for O(1) membership checks
	strikeSet map[float64]bool
	expirySet map[time.Time]bool

	LastUpdate time.Time

	// Multi-level cache for different grid configurations
	// Key: "gridSize_minMoneyness_maxMoneyness_minDays_maxDays"
	gridCache    map[string]*cachedGridEntry
	cacheTTL     time.Duration
	maxCacheSize int

	// Dirty tracking for incremental updates
	dirtyStrikes  map[float64]bool
	dirtyExpiries map[time.Time]bool

	// OPTIMIZATION #3: Track if sorting is needed
	sortDirty bool
}

type cachedGridEntry struct {
	response  IVSurfaceResponse
	timestamp time.Time
}

// IVPoint represents a single point on the IV surface
type IVPoint struct {
	Strike         float64   `json:"strike"`
	Moneyness      float64   `json:"moneyness"` // K/S (strike/spot)
	Expiration     time.Time `json:"expiration"`
	DaysToExpiry   float64   `json:"days_to_expiry"`
	ImpliedVol     float64   `json:"iv"`
	OptionType     string    `json:"option_type"`
	IsInterpolated bool      `json:"is_interpolated"`
}

// IVSurfaceResponse is the API response structure
type IVSurfaceResponse struct {
	Underlying string    `json:"underlying"`
	SpotPrice  float64   `json:"spot_price"`
	LastUpdate time.Time `json:"last_update"`
	Calls      []IVPoint `json:"calls"`
	Puts       []IVPoint `json:"puts"`
}

// NewIVSurface creates a new IV surface for an underlying
func NewIVSurface(underlying string) *IVSurface {
	return &IVSurface{
		Underlying:    underlying,
		CallIV:        make(map[float64]map[time.Time]float64, 50), // Pre-allocate for ~50 strikes
		PutIV:         make(map[float64]map[time.Time]float64, 50), // Pre-allocate for ~50 strikes
		Strikes:       make([]float64, 0, 50),                      // Pre-allocate capacity
		Expirations:   make([]time.Time, 0, 10),                    // Pre-allocate capacity
		strikeSet:     make(map[float64]bool, 50),
		expirySet:     make(map[time.Time]bool, 10),
		gridCache:     make(map[string]*cachedGridEntry, 10),
		cacheTTL:      5 * time.Second,
		maxCacheSize:  10,
		dirtyStrikes:  make(map[float64]bool, 50),
		dirtyExpiries: make(map[time.Time]bool, 10),
	}
}

// InitializeFromOptions batch-initializes the surface from existing options
func (s *IVSurface) InitializeFromOptions(options []*types.OptionState) {
	s.mu.Lock()
	defer s.mu.Unlock()

	// OPTIMIZATION #5: Use pooled maps
	strikeSet := strikeSetPool.Get().(map[float64]bool)
	expirySet := expirySetPool.Get().(map[time.Time]bool)
	defer func() {
		// Clear and return to pool
		for k := range strikeSet {
			delete(strikeSet, k)
		}
		strikeSetPool.Put(strikeSet)
		for k := range expirySet {
			delete(expirySet, k)
		}
		expirySetPool.Put(expirySet)
	}()

	callCount := 0
	putCount := 0

	// OPTIMIZATION #2: Pre-allocate strike maps for known strikes
	knownStrikes := make(map[float64]bool, len(options)/10)
	for _, opt := range options {
		if opt.MarkIV > 0 && opt.MarkIV <= 500.0 {
			knownStrikes[opt.Strike] = true
		}
	}

	// Pre-allocate all strike maps upfront
	for strike := range knownStrikes {
		if s.CallIV[strike] == nil {
			s.CallIV[strike] = make(map[time.Time]float64, 10)
		}
		if s.PutIV[strike] == nil {
			s.PutIV[strike] = make(map[time.Time]float64, 10)
		}
	}

	for _, opt := range options {
		// Validate IV (Deribit sends IV in percentage format, e.g., 58.03 = 58.03%)
		if opt.MarkIV <= 0 || opt.MarkIV > 500.0 {
			continue // Skip invalid IVs (0 or > 500%)
		}

		// Select appropriate grid
		grid := s.CallIV
		if opt.OptionType == "put" {
			grid = s.PutIV
			putCount++
		} else {
			callCount++
		}

		// Store IV (map already pre-allocated)
		grid[opt.Strike][opt.ExpirationTime] = opt.MarkIV

		// Track unique strikes and expirations
		strikeSet[opt.Strike] = true
		expirySet[opt.ExpirationTime] = true

		// Update spot price (use underlying price from any option)
		if opt.UnderlyingPrice > 0 {
			s.SpotPrice = opt.UnderlyingPrice
		}
	}

	// Rebuild sorted axes
	s.rebuildAxesUnsafe(strikeSet, expirySet)
	s.LastUpdate = time.Now()

	logger.Info("IV Surface initialized",
		zap.String("underlying", s.Underlying),
		zap.Int("calls", callCount),
		zap.Int("puts", putCount),
		zap.Int("strikes", len(strikeSet)),
		zap.Int("expirations", len(expirySet)),
	)
}

// UpdateSpotPrice updates the spot price (thread-safe)
func (s *IVSurface) UpdateSpotPrice(spotPrice float64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if spotPrice > 0 {
		s.SpotPrice = spotPrice
	}
}

// UpdateIV updates a single IV point (thread-safe)
func (s *IVSurface) UpdateIV(strike float64, expiry time.Time, iv float64, optType string, spotPrice float64) {
	s.mu.Lock()
	defer s.mu.Unlock()

	// Validate IV (Deribit sends IV in percentage format, e.g., 58.03 = 58.03%)
	if iv <= 0 || iv > 500.0 {
		return // Skip invalid IVs
	}

	// OPTIMIZATION #2: Pre-allocate strike map if needed
	isNewStrike := false
	if optType == "put" {
		if s.PutIV[strike] == nil {
			s.PutIV[strike] = make(map[time.Time]float64, 10)
			isNewStrike = true
		}
		s.PutIV[strike][expiry] = iv
	} else {
		if s.CallIV[strike] == nil {
			s.CallIV[strike] = make(map[time.Time]float64, 10)
			isNewStrike = true
		}
		s.CallIV[strike][expiry] = iv
	}

	// Mark this region as dirty for incremental cache invalidation
	s.dirtyStrikes[strike] = true
	s.dirtyExpiries[expiry] = true

	// Update spot price
	if spotPrice > 0 {
		s.SpotPrice = spotPrice
	}

	// Rebuild axes if new strike or expiration
	// OPTIMIZATION #3: Mark sort as dirty when adding new strike/expiry
	if isNewStrike || !s.expirySet[expiry] {
		s.sortDirty = true
		s.rebuildAxesIfNeededUnsafe(strike, expiry)
	}

	s.LastUpdate = time.Now()

	// Invalidate cache only if we have significant changes (batch invalidation)
	// This prevents cache thrashing on every single update
	if len(s.dirtyStrikes) > 5 || len(s.dirtyExpiries) > 2 {
		s.invalidateCacheUnsafe()
		s.dirtyStrikes = make(map[float64]bool, 50)
		s.dirtyExpiries = make(map[time.Time]bool, 10)
	}
}

// invalidateCacheUnsafe clears the grid cache (assumes lock is held)
func (s *IVSurface) invalidateCacheUnsafe() {
	s.gridCache = make(map[string]*cachedGridEntry, s.maxCacheSize)
}

// GetInterpolatedGrid returns an interpolated IV surface grid
// gridSize: number of points along each axis (e.g., 20 = 20x20 grid)
// minMoneyness, maxMoneyness: filter range (e.g., 0.7 to 1.3)
// minDays, maxDays: filter range for days to expiry (e.g., 7 to 365)
func (s *IVSurface) GetInterpolatedGrid(gridSize int, minMoneyness, maxMoneyness, minDays, maxDays float64) IVSurfaceResponse {
	// Generate cache key for this specific configuration
	cacheKey := fmt.Sprintf("%d_%.2f_%.2f_%.0f_%.0f", gridSize, minMoneyness, maxMoneyness, minDays, maxDays)

	// Check multi-level cache first (with read lock)
	s.mu.RLock()
	if entry, ok := s.gridCache[cacheKey]; ok && time.Since(entry.timestamp) < s.cacheTTL {
		cached := entry.response
		s.mu.RUnlock()
		return cached // Cache hit - return immediately (~100ns)
	}
	s.mu.RUnlock()

	// Cache miss - compute interpolated grid
	s.mu.RLock()

	// Check if we have sufficient data
	if s.SpotPrice <= 0 || len(s.Strikes) < 2 || len(s.Expirations) < 2 {
		// Not enough data for interpolation, return actual points inline
		result := s.getAllPointsUnsafe()
		s.mu.RUnlock()
		return result
	}

	// Copy data needed for interpolation (minimize lock hold time)
	spotPrice := s.SpotPrice
	underlying := s.Underlying

	// Copy strikes and expirations
	strikes := make([]float64, len(s.Strikes))
	copy(strikes, s.Strikes)
	expirations := make([]time.Time, len(s.Expirations))
	copy(expirations, s.Expirations)

	// Deep copy IV grids
	callIVCopy := make(map[float64]map[time.Time]float64, len(s.CallIV))
	for strike, expiryMap := range s.CallIV {
		callIVCopy[strike] = make(map[time.Time]float64, len(expiryMap))
		for expiry, iv := range expiryMap {
			callIVCopy[strike][expiry] = iv
		}
	}

	putIVCopy := make(map[float64]map[time.Time]float64, len(s.PutIV))
	for strike, expiryMap := range s.PutIV {
		putIVCopy[strike] = make(map[time.Time]float64, len(expiryMap))
		for expiry, iv := range expiryMap {
			putIVCopy[strike][expiry] = iv
		}
	}

	s.mu.RUnlock()

	// Now do expensive interpolation WITHOUT holding lock
	now := time.Now()
	var calls, puts []IVPoint

	// Helper function to interpolate for a given option type (uses copied data)
	interpolateGrid := func(ivGrid map[float64]map[time.Time]float64, optType string) []IVPoint {
		// Preallocate with estimated capacity
		points := make([]IVPoint, 0, gridSize*gridSize)

		// OPTIMIZATION #5: Use pooled maps for temporary sets
		strikeSet := strikeSetPool.Get().(map[float64]bool)
		expirySet := expirySetPool.Get().(map[time.Time]bool)
		defer func() {
			for k := range strikeSet {
				delete(strikeSet, k)
			}
			strikeSetPool.Put(strikeSet)
			for k := range expirySet {
				delete(expirySet, k)
			}
			expirySetPool.Put(expirySet)
		}()
		for strike, expiryMap := range ivGrid {
			strikeSet[strike] = true
			for expiry := range expiryMap {
				expirySet[expiry] = true
			}
		}

		// Convert to sorted slices
		gridStrikes := make([]float64, 0, len(strikeSet))
		for strike := range strikeSet {
			gridStrikes = append(gridStrikes, strike)
		}
		sort.Float64s(gridStrikes)

		gridExpiries := make([]time.Time, 0, len(expirySet))
		for expiry := range expirySet {
			gridExpiries = append(gridExpiries, expiry)
		}
		sort.Slice(gridExpiries, func(i, j int) bool {
			return gridExpiries[i].Before(gridExpiries[j])
		})

		// Filter strikes by moneyness range (preallocate)
		validStrikes := make([]float64, 0, len(gridStrikes))
		for _, strike := range gridStrikes {
			moneyness := strike / spotPrice
			if moneyness >= minMoneyness && moneyness <= maxMoneyness {
				validStrikes = append(validStrikes, strike)
			}
		}

		// Filter expirations by days range (preallocate)
		validExpiries := make([]time.Time, 0, len(gridExpiries))
		for _, expiry := range gridExpiries {
			days := daysToExpiry(expiry)
			if days >= minDays && days <= maxDays {
				validExpiries = append(validExpiries, expiry)
			}
		}

		if len(validStrikes) < 2 || len(validExpiries) < 2 {
			return points // Not enough data after filtering
		}

		// Generate uniform grid in moneyness space
		minStrike := validStrikes[0]
		maxStrike := validStrikes[len(validStrikes)-1]
		targetStrikes := linspace(minStrike, maxStrike, gridSize)

		// Generate uniform grid in time space
		minExpiryDays := daysToExpiry(validExpiries[0])                    // Nearest expiry
		maxExpiryDays := daysToExpiry(validExpiries[len(validExpiries)-1]) // Farthest expiry
		targetDays := linspace(minExpiryDays, maxExpiryDays, gridSize)

		// Pass 1: For each expiration, interpolate IVs along strike axis
		expiryIVs := make(map[time.Time][]float64, len(validExpiries)) // expiry -> IVs at target strikes
		for _, expiry := range validExpiries {
			// Preallocate slices
			strikePoints := make([]float64, 0, len(validStrikes))
			ivPoints := make([]float64, 0, len(validStrikes))

			// Collect actual data points for this expiration
			for _, strike := range validStrikes {
				if ivMap, ok := ivGrid[strike]; ok {
					if iv, ok := ivMap[expiry]; ok {
						strikePoints = append(strikePoints, strike)
						ivPoints = append(ivPoints, iv)
					}
				}
			}

			if len(strikePoints) >= 2 {
				// Interpolate along strike axis
				interpolatedIVs := interpolateAlongAxis(strikePoints, ivPoints, targetStrikes)
				expiryIVs[expiry] = interpolatedIVs
			}
		}

		// Pass 2: For each target strike, interpolate IVs along time axis
		for i, targetStrike := range targetStrikes {
			// Preallocate slices
			expiryDays := make([]float64, 0, len(validExpiries))
			ivValues := make([]float64, 0, len(validExpiries))

			// Collect interpolated IVs from Pass 1
			for _, expiry := range validExpiries {
				if interpolatedIVs, ok := expiryIVs[expiry]; ok && i < len(interpolatedIVs) {
					expiryDays = append(expiryDays, daysToExpiry(expiry))
					ivValues = append(ivValues, interpolatedIVs[i])
				}
			}

			if len(expiryDays) >= 2 {
				// Interpolate along time axis
				interpolatedIVs := interpolateAlongAxis(expiryDays, ivValues, targetDays)

				// Create IV points for each target expiration
				for j, days := range targetDays {
					if j < len(interpolatedIVs) && interpolatedIVs[j] > 0 {
						// Approximate expiration time from days
						targetExpiry := now.Add(time.Duration(days * 24 * float64(time.Hour)))
						moneyness := targetStrike / spotPrice

						points = append(points, IVPoint{
							Strike:         targetStrike,
							Moneyness:      moneyness,
							Expiration:     targetExpiry,
							DaysToExpiry:   days,
							ImpliedVol:     interpolatedIVs[j],
							OptionType:     optType,
							IsInterpolated: true,
						})
					}
				}
			}
		}

		return points
	}

	// Interpolate calls and puts separately (using copied data)
	// Use goroutines for parallel interpolation only for large grids (>= 30x30)
	// For small grids, sequential is faster (no goroutine overhead)
	var callsResult, putsResult []IVPoint
	interpStart := time.Now()

	if gridSize >= 30 {
		// Parallel for large grids (900+ points)
		var wg sync.WaitGroup
		wg.Add(2)

		go func() {
			defer wg.Done()
			callsResult = interpolateGrid(callIVCopy, "call")
		}()

		go func() {
			defer wg.Done()
			putsResult = interpolateGrid(putIVCopy, "put")
		}()

		wg.Wait()
		calls = callsResult
		puts = putsResult
	} else {
		// Sequential for small grids (faster, no goroutine overhead)
		calls = interpolateGrid(callIVCopy, "call")
		puts = interpolateGrid(putIVCopy, "put")
	}

	interpDuration := time.Since(interpStart)

	// Only log if interpolation takes >1ms (avoid log spam)
	if interpDuration > time.Millisecond {
		logger.Debug("IV Surface interpolation completed",
			zap.String("underlying", underlying),
			zap.Int("calls", len(calls)),
			zap.Int("puts", len(puts)),
			zap.Duration("duration", interpDuration),
			zap.Int("grid_size", gridSize),
		)
	}

	result := IVSurfaceResponse{
		Underlying: underlying,
		SpotPrice:  spotPrice,
		LastUpdate: now,
		Calls:      calls,
		Puts:       puts,
	}

	// Cache the result with optimized LRU eviction
	s.mu.Lock()

	// Evict oldest entry if cache is full (optimized: single pass)
	if len(s.gridCache) >= s.maxCacheSize {
		var oldestKey string
		oldestTime := time.Now()

		for k, v := range s.gridCache {
			if v.timestamp.Before(oldestTime) {
				oldestKey = k
				oldestTime = v.timestamp
			}
		}
		delete(s.gridCache, oldestKey)
	}

	// Store new entry
	s.gridCache[cacheKey] = &cachedGridEntry{
		response:  result,
		timestamp: time.Now(),
	}

	// Clear dirty tracking after successful cache update
	s.dirtyStrikes = make(map[float64]bool)
	s.dirtyExpiries = make(map[time.Time]bool)

	s.mu.Unlock()

	return result
}

// getAllPointsUnsafe returns all IV points (assumes lock is already held)
func (s *IVSurface) getAllPointsUnsafe() IVSurfaceResponse {
	now := time.Now()
	calls := make([]IVPoint, 0, len(s.CallIV)*len(s.Expirations))
	puts := make([]IVPoint, 0, len(s.PutIV)*len(s.Expirations))

	// Extract call IVs
	for strike, expiryMap := range s.CallIV {
		for expiry, iv := range expiryMap {
			dte := time.Until(expiry).Hours() / 24.0
			moneyness := 0.0
			if s.SpotPrice > 0 {
				moneyness = strike / s.SpotPrice // K/S
			}
			calls = append(calls, IVPoint{
				Strike:         strike,
				Moneyness:      moneyness,
				Expiration:     expiry,
				DaysToExpiry:   dte,
				ImpliedVol:     iv,
				OptionType:     "call",
				IsInterpolated: false,
			})
		}
	}

	// Extract put IVs
	for strike, expiryMap := range s.PutIV {
		for expiry, iv := range expiryMap {
			dte := time.Until(expiry).Hours() / 24.0
			moneyness := 0.0
			if s.SpotPrice > 0 {
				moneyness = strike / s.SpotPrice // K/S
			}
			puts = append(puts, IVPoint{
				Strike:         strike,
				Moneyness:      moneyness,
				Expiration:     expiry,
				DaysToExpiry:   dte,
				ImpliedVol:     iv,
				OptionType:     "put",
				IsInterpolated: false,
			})
		}
	}

	return IVSurfaceResponse{
		Underlying: s.Underlying,
		SpotPrice:  s.SpotPrice,
		LastUpdate: now,
		Calls:      calls,
		Puts:       puts,
	}
}

// GetAllPoints returns all IV points as a snapshot (thread-safe)
func (s *IVSurface) GetAllPoints() IVSurfaceResponse {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.getAllPointsUnsafe()
}

// rebuildAxesUnsafe rebuilds sorted strike and expiration lists from sets (must hold write lock)
func (s *IVSurface) rebuildAxesUnsafe(strikeSet map[float64]bool, expirySet map[time.Time]bool) {
	// Update internal sets
	s.strikeSet = strikeSet
	s.expirySet = expirySet

	// OPTIMIZATION #3: Mark as dirty since we're rebuilding
	s.sortDirty = true

	// Rebuild sorted slices
	s.rebuildSortedAxes()
}

// rebuildAxesIfNeededUnsafe checks if axes need rebuilding (must hold write lock)
func (s *IVSurface) rebuildAxesIfNeededUnsafe(strike float64, expiry time.Time) {
	needRebuild := false

	// O(1) lookup using fast sets
	if !s.strikeSet[strike] {
		s.strikeSet[strike] = true
		needRebuild = true
	}

	if !s.expirySet[expiry] {
		s.expirySet[expiry] = true
		needRebuild = true
	}

	if needRebuild {
		// OPTIMIZATION #3: Mark as dirty when adding new elements
		s.sortDirty = true
		// Only rebuild sorted slices (sets are already updated)
		s.rebuildSortedAxes()
	}
}

// rebuildSortedAxes rebuilds only the sorted slices from the sets
func (s *IVSurface) rebuildSortedAxes() {
	// OPTIMIZATION #3: Skip if already sorted
	if !s.sortDirty {
		return
	}

	// Rebuild strikes from set
	s.Strikes = make([]float64, 0, len(s.strikeSet))
	for strike := range s.strikeSet {
		s.Strikes = append(s.Strikes, strike)
	}
	sort.Float64s(s.Strikes)

	// Rebuild expirations from set
	s.Expirations = make([]time.Time, 0, len(s.expirySet))
	for expiry := range s.expirySet {
		s.Expirations = append(s.Expirations, expiry)
	}
	sort.Slice(s.Expirations, func(i, j int) bool {
		return s.Expirations[i].Before(s.Expirations[j])
	})

	// Mark as clean
	s.sortDirty = false
}

// IVSurfaceManager manages IV surfaces for multiple underlyings
type IVSurfaceManager struct {
	surfaces    map[string]*IVSurface
	mu          sync.RWMutex
	updateCount atomic.Uint64 // Track total updates
}

// NewIVSurfaceManager creates a new IV surface manager
func NewIVSurfaceManager() *IVSurfaceManager {
	return &IVSurfaceManager{
		surfaces: make(map[string]*IVSurface),
	}
}

// GetSurface returns the IV surface for an underlying (creates if not exists)
func (m *IVSurfaceManager) GetSurface(underlying string) *IVSurface {
	m.mu.RLock()
	surface, exists := m.surfaces[underlying]
	m.mu.RUnlock()

	if exists {
		return surface
	}

	// Create new surface
	m.mu.Lock()
	defer m.mu.Unlock()

	// Double-check after acquiring write lock
	if surface, exists := m.surfaces[underlying]; exists {
		return surface
	}

	surface = NewIVSurface(underlying)
	m.surfaces[underlying] = surface
	return surface
}

// UpdateSpotPrice updates spot price for a specific underlying
func (m *IVSurfaceManager) UpdateSpotPrice(underlying string, spotPrice float64) {
	surface := m.GetSurface(underlying)
	surface.UpdateSpotPrice(spotPrice)
}

// UpdateIV updates IV for a specific underlying
func (m *IVSurfaceManager) UpdateIV(underlying string, strike float64, expiry time.Time, iv float64, optType string, spotPrice float64) {
	surface := m.GetSurface(underlying)
	surface.UpdateIV(strike, expiry, iv, optType, spotPrice)
	m.updateCount.Add(1)
}

// RebuildFromCache rebuilds the IV surface from the Redis cache
func (m *IVSurfaceManager) RebuildFromCache(underlying string, options []*types.OptionState) {
	surface := m.GetSurface(underlying)

	surface.mu.Lock()
	defer surface.mu.Unlock()

	// Clear existing data
	surface.CallIV = make(map[float64]map[time.Time]float64, 500)
	surface.PutIV = make(map[float64]map[time.Time]float64, 500)
	surface.strikeSet = make(map[float64]bool, 100)
	surface.expirySet = make(map[time.Time]bool, 20)

	// Rebuild from options (slice iteration)
	for _, opt := range options {
		if opt.Underlying != underlying {
			continue
		}

		// Update spot price
		if opt.UnderlyingPrice > 0 {
			surface.SpotPrice = opt.UnderlyingPrice
		}

		// Skip invalid IVs
		if opt.MarkIV <= 0 || opt.MarkIV > 500.0 {
			continue
		}

		// OPTIMIZATION #2: Pre-allocate strike maps
		if opt.OptionType == "put" {
			if surface.PutIV[opt.Strike] == nil {
				surface.PutIV[opt.Strike] = make(map[time.Time]float64, 10)
			}
			surface.PutIV[opt.Strike][opt.ExpirationTime] = opt.MarkIV
		} else {
			if surface.CallIV[opt.Strike] == nil {
				surface.CallIV[opt.Strike] = make(map[time.Time]float64, 10)
			}
			surface.CallIV[opt.Strike][opt.ExpirationTime] = opt.MarkIV
		}

		surface.strikeSet[opt.Strike] = true
		surface.expirySet[opt.ExpirationTime] = true
	}

	// Rebuild sorted axes
	surface.Strikes = make([]float64, 0, len(surface.strikeSet))
	for strike := range surface.strikeSet {
		surface.Strikes = append(surface.Strikes, strike)
	}
	sort.Float64s(surface.Strikes)

	surface.Expirations = make([]time.Time, 0, len(surface.expirySet))
	for expiry := range surface.expirySet {
		surface.Expirations = append(surface.Expirations, expiry)
	}
	sort.Slice(surface.Expirations, func(i, j int) bool {
		return surface.Expirations[i].Before(surface.Expirations[j])
	})

	surface.LastUpdate = time.Now()

	// OPTIMIZATION #3: Mark sort as dirty after rebuild
	surface.sortDirty = true

	// Invalidate all caches
	surface.gridCache = make(map[string]*cachedGridEntry, 10)
}

// GetAllPoints returns all IV points for an underlying
func (m *IVSurfaceManager) GetAllPoints(underlying string) IVSurfaceResponse {
	surface := m.GetSurface(underlying)
	return surface.GetAllPoints()
}

// GetInterpolatedGrid returns an interpolated IV surface grid for an underlying
func (m *IVSurfaceManager) GetInterpolatedGrid(underlying string, gridSize int, minMoneyness, maxMoneyness, minDays, maxDays float64) IVSurfaceResponse {
	surface := m.GetSurface(underlying)
	return surface.GetInterpolatedGrid(gridSize, minMoneyness, maxMoneyness, minDays, maxDays)
}

// GetStats returns statistics about all surfaces (for debugging)
func (m *IVSurfaceManager) GetStats() map[string]interface{} {
	m.mu.RLock()
	defer m.mu.RUnlock()

	stats := make(map[string]interface{})
	stats["total_updates"] = m.updateCount.Load()

	for underlying, surface := range m.surfaces {
		surface.mu.RLock()
		stats[underlying] = map[string]interface{}{
			"calls":       len(surface.CallIV),
			"puts":        len(surface.PutIV),
			"strikes":     len(surface.Strikes),
			"expirations": len(surface.Expirations),
			"spot_price":  surface.SpotPrice,
			"last_update": surface.LastUpdate,
		}
		surface.mu.RUnlock()
	}

	return stats
}

// GetUpdateCount returns the total number of IV updates
func (m *IVSurfaceManager) GetUpdateCount() uint64 {
	return m.updateCount.Load()
}
