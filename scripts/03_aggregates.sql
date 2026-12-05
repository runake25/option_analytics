-- ============================================================================
-- Continuous Aggregates - Multi-resolution time-series
-- ============================================================================
-- Pre-aggregated data for fast chart queries.
-- materialized_only = false makes each view real-time: it unions the materialized buckets with the raw
-- ticks newer than the last refresh, so the newest chart point is current instead of lagging a whole
-- refresh window behind. (Default is true, which is what left the 7-day chart up to ~2.7 h stale.)
-- ============================================================================

-- ============================================================================
-- 1. option_1min - 1-minute aggregates (for 1-hour charts)
-- ============================================================================
-- Retention: 30 days | Refresh: Every 1 minute
-- ============================================================================

CREATE MATERIALIZED VIEW IF NOT EXISTS option_1min
WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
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

-- Retention policy: Keep 30 days
SELECT add_retention_policy('option_1min', INTERVAL '30 days', schedule_interval => INTERVAL '1 hour', if_not_exists => TRUE);

-- Refresh policy: Every 1 minute (after 15 min delay)
SELECT add_continuous_aggregate_policy('option_1min',
    start_offset => INTERVAL '15 minutes',
    end_offset => INTERVAL '0 minutes',
    schedule_interval => INTERVAL '1 minute',
    if_not_exists => TRUE
);

\echo '✓ option_1min continuous aggregate created (30d retention, 1min refresh)'

-- ============================================================================
-- 2. option_15min - 15-minute aggregates (for 1-day charts)
-- ============================================================================
-- Retention: 365 days | Refresh: Every 15 minutes
-- ============================================================================

CREATE MATERIALIZED VIEW IF NOT EXISTS option_15min
WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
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

-- Retention policy: Keep 365 days
SELECT add_retention_policy('option_15min', INTERVAL '365 days', if_not_exists => TRUE);

-- Refresh policy: every 15 minutes over the last 3 hours. The window must stay inside the raw
-- retention (option_ticks keeps 2 days): refreshing a bucket whose raw rows were already dropped
-- recomputes it from nothing and deletes it.
SELECT add_continuous_aggregate_policy('option_15min',
    start_offset => INTERVAL '3 hours',
    end_offset => INTERVAL '0 minutes',
    schedule_interval => INTERVAL '15 minutes',
    if_not_exists => TRUE
);

\echo '✓ option_15min continuous aggregate created (365d retention, 15min refresh)'

-- ============================================================================
-- 3. option_1hour - 1-hour aggregates (for 7-day charts)
-- ============================================================================
-- Retention: 365 days | Refresh: Every 1 hour
-- ============================================================================

CREATE MATERIALIZED VIEW IF NOT EXISTS option_1hour
WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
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

-- Retention policy: Keep 365 days
SELECT add_retention_policy('option_1hour', INTERVAL '365 days', if_not_exists => TRUE);

-- Refresh policy: every hour over the last 3 hours, inside the 2-day raw retention (see option_15min).
-- A 24-hour window here re-refreshed buckets whose raw ticks were gone and deleted them, so the
-- hourly history only ever held about the last few hours.
SELECT add_continuous_aggregate_policy('option_1hour',
    start_offset => INTERVAL '3 hours',
    end_offset => INTERVAL '0 minutes',
    schedule_interval => INTERVAL '1 hour',
    if_not_exists => TRUE
);

\echo '✓ option_1hour continuous aggregate created (365d retention, 1h refresh)'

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
\echo '  - option_1min (30d retention)'
\echo '  - option_15min (365d retention)'
\echo '  - option_1hour (365d retention)'
\echo ''
