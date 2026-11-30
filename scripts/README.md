# Database Setup Scripts

Clean, consolidated SQL scripts for TimescaleDB setup.

## Database Overview

### Architecture

The database uses a **two-tier architecture** optimized for high-frequency options data:

1. **Live layer (Go process + Redis)** - the backend keeps the live chain in memory and
   publishes one batched update per second through Redis Pub/Sub; Redis also keeps the
   latest chain in a hash for warm restarts

2. **Cold Layer (TimescaleDB)** - Historical data
   - Persistent storage with automatic compression
   - Multi-resolution aggregates for fast queries
   - Automatic retention policies

### Tables

#### 1. `option_ticks` (Raw Tick Data)
Primary table storing market-observable data from Deribit WebSocket.

**Fields:**
- `time` - Timestamp (TIMESTAMPTZ, primary key)
- `instrument_name` - Option identifier (e.g., "BTC-27DEC24-95000-C")
- `mark_price` - Mark price in underlying currency (BTC/ETH)
- `underlying_price` - Spot price of underlying asset
- `mark_iv` - Mark implied volatility (%)
- `bid_price`, `ask_price` - Best bid/ask prices
- `delta`, `gamma`, `vega`, `theta`, `rho` - Option Greeks
- `open_interest` - Open interest (contracts)
- `volume_usd` - 24h trading volume in USD

**Retention:** 4 hours (raw data)  
**Compression:** After 1 hour (90% space savings)  
**Storage:** ~100 MB

**Usage:**
- Real-time option pricing
- Short-term analysis (last 4 hours)
- Source for continuous aggregates

#### 2. `model_calibrations` (Model Parameters)
Audit trail for Black-Scholes and Bates model calibrations.

**Fields:**
- `time` - Calibration timestamp
- `underlying` - Asset (BTC/ETH)
- `model_type` - Model name (e.g., "bates", "black_scholes")
- `params` - Model parameters (JSONB)
- `fit_error` - Calibration error metric
- `model_ver` - Model version number

**Retention:** 7 days  
**Compression:** After 1 hour  
**Storage:** ~10 MB

**Usage:**
- Track model parameter evolution
- Audit model performance
- Reproduce historical pricing

### Continuous Aggregates (Views)

Pre-computed aggregates for fast historical queries.

#### 1. `option_1min` (1-Minute Bars)
**Retention:** 4 hours  
**Refresh:** Every 1 minute  
**Storage:** ~150 MB

**Usage:** 1-hour charts, recent price action

#### 2. `option_15min` (15-Minute Bars)
**Retention:** 3 days  
**Refresh:** Every 15 minutes  
**Storage:** ~200 MB

**Usage:** 1-day charts, intraday analysis

#### 3. `option_1hour` (1-Hour Bars)
**Retention:** 10 days  
**Refresh:** Every 1 hour  
**Storage:** ~100 MB

**Usage:** 7-day charts, weekly trends

### Data Flow

```
Deribit WebSocket (200 msg/sec)
    ↓
Redis Cache (hot data, <1ms latency)
    ↓
TimescaleDB (every 30 seconds)
    ↓
option_ticks (raw, 4h retention)
    ↓
Continuous Aggregates (1min, 15min, 1hour)
```

### Query Patterns

**Real-time data (last 4 hours):**
```sql
SELECT * FROM option_ticks 
WHERE instrument_name = 'BTC-27DEC24-95000-C'
  AND time > NOW() - INTERVAL '1 hour'
ORDER BY time DESC;
```

**Historical data (1-day chart):**
```sql
SELECT * FROM option_15min
WHERE instrument_name = 'BTC-27DEC24-95000-C'
  AND bucket > NOW() - INTERVAL '1 day'
ORDER BY bucket;
```

**High-volume options:**
```sql
SELECT instrument_name, volume_usd
FROM option_ticks
WHERE time > NOW() - INTERVAL '1 hour'
  AND volume_usd > 1000000
ORDER BY volume_usd DESC;
```

## Setup Order

Run these scripts in order to set up your database:

### 1. Schema Setup
```bash
psql -U postgres -d crypto_options_db -f scripts/01_schema.sql
```

Creates the base tables:
- `option_ticks` - Raw tick data with volume_usd column
- `model_calibrations` - Model parameters audit trail

### 2. Policies Setup
```bash
psql -U postgres -d crypto_options_db -f scripts/02_policies.sql
```

Configures automatic data lifecycle:
- Retention policies (4h for ticks, 7d for calibrations)
- Compression policies (compress after 1 hour)

### 3. Aggregates Setup
```bash
psql -U postgres -d crypto_options_db -f scripts/03_aggregates.sql
```

Creates continuous aggregates for fast queries:
- `option_1min` - 1-minute bars (4h retention)
- `option_15min` - 15-minute bars (3d retention)
- `option_1hour` - 1-hour bars (10d retention)

Both refresh only the last 3 hours, which stays inside the 4-hour raw retention. Refreshing a bucket whose raw
ticks were already dropped deletes that bucket.

### 4. Existing databases: fix the refresh windows
Databases created before this fix refresh `option_1hour` over 24 hours, so its history only reaches back 4-5
hours. Run once on such a database (new databases already get the fixed policies from `03_aggregates.sql`):
```bash
psql -U postgres -d crypto_options_db -f scripts/05_fix_refresh_offsets.sql
```

## Quick Setup

Run all scripts at once:
```bash
psql -U postgres -d crypto_options_db -f scripts/01_schema.sql
psql -U postgres -d crypto_options_db -f scripts/02_policies.sql
psql -U postgres -d crypto_options_db -f scripts/03_aggregates.sql
```

## Storage Estimates

- Raw ticks (4h): ~100 MB
- 1-minute aggregates (4h): ~150 MB
- 15-minute aggregates (3d): ~200 MB
- 1-hour aggregates (10d): ~100 MB
- **Total: ~550 MB for 7 days**

## Features

- ✅ Automatic compression (90% space savings)
- ✅ Automatic retention (old data cleanup)
- ✅ Multi-resolution aggregates (fast queries)
- ✅ volume_usd column included
- ✅ Optimized indexes
