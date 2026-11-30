-- ============================================================================
-- Continuous Aggregates - Multi-resolution time-series
-- ============================================================================
-- Pre-aggregated data for fast chart queries
-- ============================================================================

-- ============================================================================
-- 1. option_1min - 1-minute aggregates (for 1-hour charts)
-- ============================================================================
-- Retention: 4 hours | Refresh: Every 1 minute | Storage: ~150 MB
-- ============================================================================

CREATE MATERIALIZED VIEW IF NOT EXISTS option_1min
WITH (timescaledb.continuous) AS
SELECT 
    time_bucket('1 minute', time) AS bucket,
    instrument_name,
    LAST(mark_price, time) AS mark_price,
    LAST(underlying_price, time) AS underlying_price,
    LAST(mark_iv, time) AS mark_iv,
    AVG(delta) AS delta,
    AVG(gamma) AS gamma,
    AVG(vega) AS vega,
    AVG(theta) AS theta,
    LAST(open_interest, time) AS open_interest,
    AVG(volume_usd) AS volume_usd
FROM option_ticks
GROUP BY bucket, instrument_name
WITH NO DATA;

-- Retention policy: Keep 4 hours
SELECT add_retention_policy('option_1min', INTERVAL '4 hours', schedule_interval => INTERVAL '1 hour', if_not_exists => TRUE);

-- Refresh policy: Every 1 minute (after 15 min delay)
SELECT add_continuous_aggregate_policy('option_1min',
    start_offset => INTERVAL '15 minutes',
    end_offset => INTERVAL '0 minutes',
    schedule_interval => INTERVAL '1 minute',
    if_not_exists => TRUE
);

\echo '✓ option_1min continuous aggregate created (4h retention, 1min refresh)'

-- ============================================================================
-- 2. option_15min - 15-minute aggregates (for 1-day charts)
-- ============================================================================
-- Retention: 3 days | Refresh: Every 15 minutes | Storage: ~200 MB
-- ============================================================================

CREATE MATERIALIZED VIEW IF NOT EXISTS option_15min
WITH (timescaledb.continuous) AS
SELECT 
    time_bucket('15 minutes', time) AS bucket,
    instrument_name,
    LAST(mark_price, time) AS mark_price,
    LAST(underlying_price, time) AS underlying_price,
    LAST(mark_iv, time) AS mark_iv,
    AVG(delta) AS delta,
    AVG(gamma) AS gamma,
    AVG(vega) AS vega,
    AVG(theta) AS theta,
    LAST(open_interest, time) AS open_interest,
    AVG(volume_usd) AS volume_usd
FROM option_ticks
GROUP BY bucket, instrument_name
WITH NO DATA;

-- Retention policy: Keep 3 days
SELECT add_retention_policy('option_15min', INTERVAL '3 days', if_not_exists => TRUE);

-- Refresh policy: every 15 minutes over the last 3 hours. The window must stay inside the raw
-- retention (option_ticks keeps 4 hours): refreshing a bucket whose raw rows were already dropped
-- recomputes it from nothing and deletes it.
SELECT add_continuous_aggregate_policy('option_15min',
    start_offset => INTERVAL '3 hours',
    end_offset => INTERVAL '0 minutes',
    schedule_interval => INTERVAL '15 minutes',
    if_not_exists => TRUE
);

\echo '✓ option_15min continuous aggregate created (3d retention, 15min refresh)'

-- ============================================================================
-- 3. option_1hour - 1-hour aggregates (for 7-day charts)
-- ============================================================================
-- Retention: 10 days | Refresh: Every 1 hour | Storage: ~100 MB
-- ============================================================================

CREATE MATERIALIZED VIEW IF NOT EXISTS option_1hour
WITH (timescaledb.continuous) AS
SELECT 
    time_bucket('1 hour', time) AS bucket,
    instrument_name,
    LAST(mark_price, time) AS mark_price,
    LAST(underlying_price, time) AS underlying_price,
    LAST(mark_iv, time) AS mark_iv,
    AVG(delta) AS delta,
    AVG(gamma) AS gamma,
    AVG(vega) AS vega,
    AVG(theta) AS theta,
    LAST(open_interest, time) AS open_interest,
    AVG(volume_usd) AS volume_usd
FROM option_ticks
GROUP BY bucket, instrument_name
WITH NO DATA;

-- Retention policy: Keep 10 days
SELECT add_retention_policy('option_1hour', INTERVAL '10 days', if_not_exists => TRUE);

-- Refresh policy: every hour over the last 3 hours, inside the 4-hour raw retention (see option_15min).
-- A 24-hour window here re-refreshed buckets whose raw ticks were gone and deleted them, so the
-- "10-day" hourly history only ever held about the last 4-5 hours.
SELECT add_continuous_aggregate_policy('option_1hour',
    start_offset => INTERVAL '3 hours',
    end_offset => INTERVAL '0 minutes',
    schedule_interval => INTERVAL '1 hour',
    if_not_exists => TRUE
);

\echo '✓ option_1hour continuous aggregate created (10d retention, 1h refresh)'

-- ============================================================================
-- Verify continuous aggregates
-- ============================================================================

\echo ''
\echo '=== Continuous Aggregates ==='

SELECT 
    view_name,
    schedule_interval,
    config->>'start_offset' as start_offset,
    config->>'end_offset' as end_offset
FROM timescaledb_information.jobs j
JOIN timescaledb_information.continuous_aggregates ca 
    ON j.hypertable_name = ca.materialization_hypertable_name
WHERE proc_name = 'policy_refresh_continuous_aggregate'
ORDER BY view_name;

\echo ''
\echo '=== Summary ==='
\echo 'Continuous aggregates created:'
\echo '  - option_1min (4h retention, ~150 MB)'
\echo '  - option_15min (3d retention, ~200 MB)'
\echo '  - option_1hour (10d retention, ~100 MB)'
\echo ''
\echo 'Total estimated storage: ~550 MB for 7 days'
\echo ''
