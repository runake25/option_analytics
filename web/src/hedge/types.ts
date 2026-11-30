import type { Leg } from '../position/model';

export type HedgeLeg = { kind: 'option'; leg: Leg } | { kind: 'perp'; qty: number };

export interface Position {
  legs: Leg[];
  /** Perpetual held, in coins; positive = long. */
  perpQty?: number;
  /** Spot coins held, positive = long. Backs covered calls and collars. */
  spotQty?: number;
}

/** Aggregated risk of a position. See greeks.ts for the conventions. */
export interface PositionGreeks {
  /** Net delta in coins. */
  delta: number;
  /** Net delta in USD (coins x spot index). */
  deltaUsd: number;
  /** Change in USD delta for a 1% spot move (gamma x spot^2 / 100). */
  gammaUsd: number;
  /** USD per +1 vol point. */
  vega: number;
  /** USD per calendar day. */
  theta: number;
}

export interface Scenario {
  /** P&L in USD vs. the current model value, indexed [spot][vol shift]. */
  before: number[][];
  after: number[][];
  /** Absolute spot levels, one per row. */
  spots: number[];
  /** Vol shifts in points, one per column. */
  volShifts: number[];
}

export interface Recommendation {
  id: string;
  title: string;
  rationale: string;
  legs: HedgeLeg[];
  /** Signed premium of the option legs crossing the book: positive = you pay. */
  costUsd: number;
  greeksBefore: PositionGreeks;
  greeksAfter: PositionGreeks;
  scenario: Scenario;
  warnings: string[];
  /** Worst scenario-grid P&L before and after the hedge (USD, negative = loss). */
  worstBefore: number;
  worstAfter: number;
  /** Risk removed per dollar of cost; the ranking key. */
  score: number;
}
