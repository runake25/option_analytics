-- ============================================================================
-- Retention and Compression Policies
-- ============================================================================
-- Configures automatic data lifecycle management
-- ============================================================================

-- ============================================================================
-- option_ticks policies
-- ============================================================================

-- Compression policy: Compress data older than 1 hour
SELECT add_compression_policy('option_ticks', INTERVAL '1 hour', if_not_exists => TRUE);

-- Retention policy: Keep last 4 hours of raw data
-- Hourly schedule: the default (1 day) lets a 4-hour window grow to ~28 hours.
SELECT add_retention_policy('option_ticks', INTERVAL '4 hours', schedule_interval => INTERVAL '1 hour', if_not_exists => TRUE);

\echo '✓ option_ticks policies configured (4h retention, 1h compression)'

-- ============================================================================
-- model_calibrations policies
-- ============================================================================

-- Compression policy: Compress data older than 1 hour
SELECT add_compression_policy('model_calibrations', INTERVAL '1 hour', if_not_exists => TRUE);

-- Retention policy: Keep last 7 days
SELECT add_retention_policy('model_calibrations', INTERVAL '7 days', if_not_exists => TRUE);

\echo '✓ model_calibrations policies configured (7d retention, 1h compression)'

-- ============================================================================
-- Verify policies
-- ============================================================================

\echo ''
\echo '=== Active Policies ==='

SELECT 
    hypertable_name,
    proc_name,
    config->>'drop_after' as retention,
    config->>'compress_after' as compress_after
FROM timescaledb_information.jobs
WHERE hypertable_name IN ('option_ticks', 'model_calibrations')
ORDER BY hypertable_name, proc_name;

\echo ''
\echo 'Policies configured successfully!'
\echo ''
