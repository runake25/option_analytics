-- ============================================================================
-- Migration 001: real-time continuous aggregates and longer retention
-- ============================================================================
-- For a database created before scripts/02 and 03 changed (initdb scripts only run on an empty data
-- directory). Safe to run any number of times. Run on the live DB:
--
--   docker compose -f docker-compose.prod.yml exec -T timescaledb \
--     psql -U "$POSTGRES_USER" -d crypto_options_db -v ON_ERROR_STOP=1 \
--     < scripts/migrations/001_realtime_aggregates_and_retention.sql
-- ============================================================================

-- Real-time aggregation: the newest chart point comes from the raw ticks, not the last refresh.
ALTER MATERIALIZED VIEW option_1min  SET (timescaledb.materialized_only = false);
ALTER MATERIALIZED VIEW option_15min SET (timescaledb.materialized_only = false);
ALTER MATERIALIZED VIEW option_1hour SET (timescaledb.materialized_only = false);

-- Retention: remove then add, so a re-run converges on the same policy. The refresh start_offsets
-- (15 min, 3 h, 3 h) are all strictly inside the 2-day raw retention, so they are left unchanged.
SELECT remove_retention_policy('option_ticks',  if_exists => true);
SELECT add_retention_policy('option_ticks',  INTERVAL '2 days',   schedule_interval => INTERVAL '1 hour');

SELECT remove_retention_policy('option_1min',  if_exists => true);
SELECT add_retention_policy('option_1min',   INTERVAL '30 days',  schedule_interval => INTERVAL '1 hour');

SELECT remove_retention_policy('option_15min', if_exists => true);
SELECT add_retention_policy('option_15min',  INTERVAL '365 days');

SELECT remove_retention_policy('option_1hour', if_exists => true);
SELECT add_retention_policy('option_1hour',  INTERVAL '365 days');

-- Compression on option_ticks is untouched; make sure it exists.
SELECT add_compression_policy('option_ticks', INTERVAL '1 hour', if_not_exists => TRUE);
