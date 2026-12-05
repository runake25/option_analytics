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
