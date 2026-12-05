// Type definitions for option data from backend API
// REST /api/options returns the full internal/types.OptionState; the WebSocket sends the compact
// types.WireOption (same keys, subset). Fields marked optional below are absent on the socket.

export interface OptionData {
  instrument_name: string;
  underlying: string;
  strike: number;
  expiration: string;
  days_to_expiry: number;
  option_type: string;
  mark_price: number; // Original price in underlying currency (BTC/ETH)
  mark_price_usd: number; // Mark price converted to USD
  underlying_price: number;
  mark_iv: number;
  bid_price: number;
  ask_price: number;
  /** Contracts at the best bid / ask; 0 when that side is empty. Older servers omit them: treat missing like 0. */
  bid_size?: number;
  ask_size?: number;
  bid_iv: number;
  ask_iv: number;
  open_interest: number;
  /** Not sent over the WebSocket (compact wire payload); use REST /api/options if ever needed. */
  volume_24h?: number;
  volume_usd: number;
  delta: number;
  gamma: number;
  vega: number;
  theta: number;
  rho?: number; // REST only, not on the WebSocket
  theoretical_price?: number; // REST only, not on the WebSocket
  price_deviation_pct?: number; // REST only, not on the WebSocket
  price_deviation_abs?: number; // REST only, not on the WebSocket
  timestamp: string;
}

// Time-series data points
export interface RedisMetricsPoint {
  timestamp: string;
  hit_rate: number;
  miss_rate: number;
  hits: number;
  misses: number;
}

export interface MetricsData {
  redis_cache: {
    hit_rate: number;
    miss_rate: number;
    hits: number;
    misses: number;
  };
  go_runtime: {
    num_goroutine: number;
    num_blocked_goroutine: number;
    gc_pause_ns: number;
    gc_pause_ms: number;
    num_gc: number;
    gc_cpu_fraction: number;
    gc_frequency: number;
    heap_alloc: number;
    heap_inuse: number;
    heap_idle: number;
    heap_released: number;
    stack_inuse: number;
    alloc_rate_mb_sec: number;
    heap_usage_percent: number;
  };
  latency: {
    p50_us: number;
    p95_us: number;
    p99_us: number;
    p999_us: number;
    mean_us: number;
    min_us: number;
    max_us: number;
    count: number;
    throughput_per_sec: number;
  };
  worker_pool: {
    total_workers: number;
    active_workers: number;
    peak_active_workers: number;
    queue_depth: number;
    queue_capacity: number;
    avg_processing_us: number;
    total_processed: number;
    queue_utilization: number;
  };
  data_freshness: {
    p50_us: number;
    p95_us: number;
    p99_us: number;
    mean_us: number;
    count: number;
    last_update_ms: number;
  };
  redis_time_series?: RedisMetricsPoint[];
  server_start_time: number; // Unix timestamp in seconds
  uptime_seconds: number;
}

// IV Surface types
export interface IVPoint {
  strike: number;
  moneyness: number;
  expiration: string;
  days_to_expiry: number;
  iv: number;
  option_type: string;
  is_interpolated: boolean;
}

export interface IVSurfaceData {
  underlying: string;
  spot_price: number;
  last_update: string;
  calls: IVPoint[];
  puts: IVPoint[];
}
