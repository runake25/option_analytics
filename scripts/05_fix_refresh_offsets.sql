-- ============================================================================
-- 05_fix_refresh_offsets.sql - keep continuous-aggregate refreshes inside raw retention
-- ============================================================================
-- option_ticks keeps 4 hours of raw rows. A continuous-aggregate refresh over a range whose raw rows
-- were dropped recomputes those buckets from nothing and deletes them. option_1hour refreshed the last
-- 24 hours, so its 10-day history only ever held about 4-5 hours; option_15min refreshed exactly 4 hours,
-- on the edge. Both now refresh the last 3 hours. Safe to run more than once. Lost buckets are not
-- recoverable; the hourly history fills forward from when this runs.
-- ============================================================================

SELECT remove_continuous_aggregate_policy('option_15min', if_exists => TRUE);
SELECT add_continuous_aggregate_policy('option_15min',
    start_offset => INTERVAL '3 hours',
    end_offset => INTERVAL '0 minutes',
    schedule_interval => INTERVAL '15 minutes');

SELECT remove_continuous_aggregate_policy('option_1hour', if_exists => TRUE);
SELECT add_continuous_aggregate_policy('option_1hour',
    start_offset => INTERVAL '3 hours',
    end_offset => INTERVAL '0 minutes',
    schedule_interval => INTERVAL '1 hour');

\echo '✓ option_15min and option_1hour now refresh the last 3 hours (inside the 4h raw retention)'
