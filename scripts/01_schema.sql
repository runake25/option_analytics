-- ============================================================================
-- Database Schema Setup
-- ============================================================================
-- Creates optimized TimescaleDB schema for crypto options analytics
-- Target: 550 MB storage for 7 days (vs 69 GB before optimization)
-- ============================================================================

-- Enable TimescaleDB extension
CREATE EXTENSION IF NOT EXISTS timescaledb;

-- ============================================================================
-- 1. option_ticks - Raw tick data (30-second sampling)
-- ============================================================================
-- Stores market-observable data only (NO computed fields)
-- Retention: 4 hours | Compression: After 1 hour | Storage: ~100 MB
-- ============================================================================

CREATE TABLE IF NOT EXISTS option_ticks (
    time                TIMESTAMPTZ NOT NULL,
    instrument_name     TEXT NOT NULL,
    mark_price          REAL NOT NULL,
    underlying_price    REAL NOT NULL,
    mark_iv             REAL NOT NULL,
    bid_price           REAL,
    ask_price           REAL,
    delta               REAL,
    gamma               REAL,
    vega                REAL,
    theta               REAL,
    rho                 REAL,
    open_interest       REAL,
    volume_usd          REAL DEFAULT 0.0,
    
    PRIMARY KEY (time, instrument_name)
);

-- Convert to hypertable with 30-minute chunks
SELECT create_hypertable('option_ticks', 'time', 
    if_not_exists => TRUE, 
    chunk_time_interval => INTERVAL '30 minutes'
);

-- Enable compression (90% space savings)
ALTER TABLE option_ticks SET (
    timescaledb.compress,
    timescaledb.compress_segmentby = 'instrument_name',
    timescaledb.compress_orderby = 'time DESC'
);

-- Create indexes for fast queries
CREATE INDEX IF NOT EXISTS idx_option_ticks_instrument_time 
ON option_ticks (instrument_name, time DESC);

CREATE INDEX IF NOT EXISTS idx_option_ticks_volume_usd
ON option_ticks (instrument_name, volume_usd DESC)
WHERE volume_usd > 0;

\echo '✓ option_ticks table created'

-- ============================================================================
-- 2. model_calibrations - Model parameters audit trail
-- ============================================================================
-- Stores Black-Scholes/Bates model parameters over time
-- Retention: 7 days | Compression: After 1 hour | Storage: ~10 MB
-- ============================================================================

CREATE TABLE IF NOT EXISTS model_calibrations (
    time            TIMESTAMPTZ NOT NULL,
    underlying      TEXT NOT NULL,
    model_type      TEXT NOT NULL,
    params          JSONB NOT NULL,
    fit_error       REAL,
    model_ver       BIGINT NOT NULL,
    
    PRIMARY KEY (time, underlying)
);

-- Convert to hypertable with 1-day chunks
SELECT create_hypertable('model_calibrations', 'time', 
    if_not_exists => TRUE, 
    chunk_time_interval => INTERVAL '1 day'
);

-- Enable compression
ALTER TABLE model_calibrations SET (
    timescaledb.compress,
    timescaledb.compress_segmentby = 'underlying',
    timescaledb.compress_orderby = 'time DESC'
);

\echo '✓ model_calibrations table created'

-- ============================================================================
-- Summary
-- ============================================================================
\echo ''
\echo '=== Schema Initialization Complete ==='
\echo 'Tables created:'
\echo '  - option_ticks (with volume_usd column)'
\echo '  - model_calibrations'
\echo ''
\echo 'Next steps:'
\echo '  1. Run 02_policies.sql to add retention and compression policies'
\echo '  2. Run 03_aggregates.sql to create continuous aggregates'
\echo ''
