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

-- Retention policy: Keep last 2 days of raw data
-- Hourly schedule: the default (1 day) lets the window overshoot by up to a day.
-- Every continuous-aggregate refresh start_offset in 03_aggregates.sql must stay strictly inside this
-- window: refreshing a bucket whose raw rows were already dropped recomputes it from nothing and deletes it.
SELECT add_retention_policy('option_ticks', INTERVAL '2 days', schedule_interval => INTERVAL '1 hour', if_not_exists => TRUE);

\echo '✓ option_ticks policies configured (2d retention, 1h compression)'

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
WHERE hypertable_name = 'option_ticks'
ORDER BY hypertable_name, proc_name;

\echo ''
\echo 'Policies configured successfully!'
\echo ''
