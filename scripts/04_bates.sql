-- ============================================================================
-- Bates Model Integration
-- ============================================================================
-- Adds Bates model pricing outputs and calibration tracking
-- ============================================================================

-- Add Bates outputs to existing option_ticks table
ALTER TABLE option_ticks
ADD COLUMN IF NOT EXISTS bates_price REAL,
ADD COLUMN IF NOT EXISTS bates_price_diff REAL;

\echo '✓ Added bates_price and bates_price_diff columns to option_ticks'

-- ============================================================================
-- bates_calibration - Bates model parameters audit trail
-- ============================================================================
-- Stores calibrated Bates parameters over time (daily calibration)
-- Retention: 7 days | Compression: After 1 hour | Storage: ~5 MB
-- Redis fallback: bates_params:{underlying} (24h TTL)
-- ============================================================================

CREATE TABLE IF NOT EXISTS bates_calibration (
    time TIMESTAMPTZ NOT NULL,
    underlying TEXT NOT NULL,
    
    -- Heston core parameters (stochastic volatility)
    v0 FLOAT8 NOT NULL,      -- Initial variance
    theta FLOAT8 NOT NULL,   -- Long-term variance
    kappa FLOAT8 NOT NULL,   -- Mean reversion speed
    sigma FLOAT8 NOT NULL,   -- Vol of vol
    rho FLOAT8 NOT NULL,     -- Correlation
    
    -- Jump component (Merton)
    lambda FLOAT8 NOT NULL,  -- Jump intensity
    mu_j FLOAT8 NOT NULL,    -- Mean jump size
    sigma_j FLOAT8 NOT NULL, -- Jump volatility
    
    -- Calibration metadata
    calibration_cost FLOAT8, -- Optimization objective value
    num_options_used INT,    -- Number of options used in calibration
    
    PRIMARY KEY (time, underlying)
);

-- Convert to hypertable with 1-day chunks
SELECT create_hypertable('bates_calibration', 'time', 
    if_not_exists => TRUE, 
    chunk_time_interval => INTERVAL '1 day'
);

-- Enable compression
ALTER TABLE bates_calibration SET (
    timescaledb.compress,
    timescaledb.compress_segmentby = 'underlying',
    timescaledb.compress_orderby = 'time DESC'
);

-- Create index for fast lookups
CREATE INDEX IF NOT EXISTS idx_bates_calibration_underlying_time 
ON bates_calibration (underlying, time DESC);

\echo '✓ bates_calibration table created'

-- ============================================================================
-- Summary
-- ============================================================================
\echo ''
\echo '=== Bates Model Integration Complete ==='
\echo 'Tables updated:'
\echo '  - option_ticks: Added bates_price, bates_price_diff columns'
\echo '  - bates_calibration: Created with 8 parameters + metadata'
\echo ''
\echo 'Redis keys:'
\echo '  - bates_params:{underlying} (24h TTL, fallback for calibration table)'
\echo ''

-- Convert to hypertable
SELECT create_hypertable('bates_calibration', 'time', if_not_exists => TRUE);

-- Enable compression
ALTER TABLE bates_calibration SET (
    timescaledb.compress,
    timescaledb.compress_segmentby = 'underlying',
    timescaledb.compress_orderby = 'time DESC'
);

-- Add compression policy (compress after 1 hour)
SELECT add_compression_policy('bates_calibration', INTERVAL '1 hour', if_not_exists => TRUE);

-- Add retention policy (keep 7 days)
SELECT add_retention_policy('bates_calibration', INTERVAL '7 days', if_not_exists => TRUE);

\echo '✓ bates_calibration table created (7d retention, 1h compression)'

-- ============================================================================
-- Summary
-- ============================================================================
\echo ''
\echo '=== Bates Model Setup Complete ==='
\echo 'Added:'
\echo '  - bates_price, bates_price_diff columns to option_ticks'
\echo '  - bates_calibration table for parameter tracking'
\echo ''
