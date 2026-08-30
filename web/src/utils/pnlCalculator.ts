// PnL Calculator for Options Portfolio
// Simple intrinsic value calculation at expiration

export interface SelectedOption {
  instrument_name: string;
  option_type: 'call' | 'put';
  strike: number;
  mark_price_usd: number;
  underlying: string;
  underlying_price: number;
  quantity: number; // Position size (1-999)
  expiration?: string; // Optional: for maturity validation
}

export interface PnLDataPoint {
  underlyingPrice: number;
  pnl: number;
}

/**
 * Calculate PnL for a single option at a given underlying price
 * PnL = Intrinsic Value - Entry Price
 */
export function calculateOptionPnL(
  option: SelectedOption,
  underlyingPrice: number
): number {
  const { option_type, strike, mark_price_usd, quantity } = option;

  let intrinsicValue: number;
  if (option_type === 'call') {
    // Call: max(0, price - strike)
    intrinsicValue = Math.max(0, underlyingPrice - strike);
  } else {
    // Put: max(0, strike - price)
    intrinsicValue = Math.max(0, strike - underlyingPrice);
  }

  // PnL = (what you get - what you paid) × quantity
  return (intrinsicValue - mark_price_usd) * quantity;
}

/**
 * Generate PnL curve data for portfolio of options
 * Returns array of {underlyingPrice, pnl} points
 * Smart range: adjusts to include all selected strikes
 */
export function generatePnLCurve(
  selectedOptions: SelectedOption[],
  currentPrice: number,
  rangePercent: number = 0.3 // ±30%
): PnLDataPoint[] {
  if (selectedOptions.length === 0) {
    return [];
  }

  // Find min and max strikes from selected options
  const strikes = selectedOptions.map(opt => opt.strike);
  const minStrike = Math.min(...strikes);
  const maxStrike = Math.max(...strikes);

  // Smart range: ensure all strikes are visible
  // Use wider of: current price ±30% OR strikes with 10% buffer
  const defaultMin = currentPrice * (1 - rangePercent);
  const defaultMax = currentPrice * (1 + rangePercent);
  const strikeMin = minStrike * 0.9; // 10% below lowest strike
  const strikeMax = maxStrike * 1.1; // 10% above highest strike

  const minPrice = Math.min(defaultMin, strikeMin);
  const maxPrice = Math.max(defaultMax, strikeMax);

  const numPoints = 100;
  const step = (maxPrice - minPrice) / (numPoints - 1);

  const curve: PnLDataPoint[] = [];

  for (let i = 0; i < numPoints; i++) {
    const price = minPrice + (step * i);

    // Sum PnL across all selected options
    const totalPnL = selectedOptions.reduce(
      (sum, option) => sum + calculateOptionPnL(option, price),
      0
    );

    curve.push({
      underlyingPrice: price,
      pnl: totalPnL
    });
  }

  return curve;
}

/**
 * Find breakeven points where PnL crosses zero
 * Uses linear interpolation for accuracy
 */
export function findBreakevens(curve: PnLDataPoint[]): number[] {
  if (curve.length < 2) {
    return [];
  }

  const breakevens: number[] = [];

  for (let i = 1; i < curve.length; i++) {
    const prev = curve[i - 1];
    const curr = curve[i];

    // Check for sign change (crossing zero)
    if ((prev.pnl < 0 && curr.pnl >= 0) || (prev.pnl > 0 && curr.pnl <= 0)) {
      // Linear interpolation to find exact breakeven point
      const ratio = Math.abs(prev.pnl) / (Math.abs(prev.pnl) + Math.abs(curr.pnl));
      const breakeven = prev.underlyingPrice + ratio * (curr.underlyingPrice - prev.underlyingPrice);
      breakevens.push(breakeven);
    }
  }

  return breakevens;
}

/**
 * Calculate current PnL at current underlying price
 */
export function calculateCurrentPnL(
  selectedOptions: SelectedOption[]
): number {
  if (selectedOptions.length === 0) {
    return 0;
  }

  // Use the underlying price from the first option (all should be same underlying)
  const currentPrice = selectedOptions[0].underlying_price;

  return selectedOptions.reduce(
    (sum, option) => sum + calculateOptionPnL(option, currentPrice),
    0
  );
}


