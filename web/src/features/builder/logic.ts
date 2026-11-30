import { linearPnlAt, pnlAt, toLinear, type Leg, type Linear, type PricedLeg, type PricedLinear, type Valuation } from '../../position/model';
import { int } from '../../lib/format';
import { legLabel } from '../../store/workspace';
import type { StrategyKind } from '../../hedge/strategies';
import { expiryTime } from '../../lib/options';
import type { ExpirySummary } from '../../lib/options';
import { defaultExpiry } from '../../lib/options';

export const DAY_MS = 86_400_000;

/** "70k", "1.5M", "950" for axis labels. */
export function axisNum(v: number): string {
  const a = Math.abs(v);
  const s = v < 0 ? '−' : '';
  if (a >= 1e6) return `${s}${+(a / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${s}${+(a / 1e3).toFixed(a >= 1e4 ? 0 : 1)}k`;
  return `${s}${Math.round(a)}`;
}

export function axisSigned(v: number): string {
  if (v === 0) return '0';
  return `${v > 0 ? '+' : ''}${axisNum(v)}`;
}

/** About `n` round tick values covering [lo, hi]. */
export function niceTicks(lo: number, hi: number, n: number): number[] {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / Math.max(1, n);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / mag;
  const step = (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return out;
}

export interface PayoffSeries {
  xs: number[];
  expiry: number[];
  today: number[];
}

/** Both curves on a shared x grid. `at` is the valuation time of the "today" curve. `linear` is the underlying held. */
export function payoffSeries(legs: PricedLeg[], linear: readonly Linear[], spot: number, at: number, horizon: number, ivShift: number, lo: number, hi: number, n = 140): PayoffSeries {
  const xs: number[] = [];
  const expiry: number[] = [];
  const today: number[] = [];
  for (let i = 0; i <= n; i++) {
    const S = lo + ((hi - lo) * i) / n;
    xs.push(S);
    expiry.push(bookPnlAt(legs, S, { spot, at: horizon, ivShift }, linear));
    today.push(bookPnlAt(legs, S, { spot, at, ivShift }, linear));
  }
  return { xs, expiry, today };
}

/** Spot moves (fractions) and implied-vol shifts (points) of the scenario grid. */
export const SCENARIO_MOVES = [-0.2, -0.15, -0.1, -0.05, 0, 0.05, 0.1, 0.15, 0.2];
export const SCENARIO_SHIFTS = [-10, -5, 0, 5, 10];

/**
 * P&L of option legs plus linear positions (the underlying or perpetual), at spot `S` on valuation `v`,
 * net of fees. Every builder view (payoff, overlay, scenario grid, hedge comparison) values books through this.
 */
export function bookPnlAt(legs: PricedLeg[], S: number, v: Valuation, linear: readonly Linear[] = []): number {
  return pnlAt(legs, S, v) + linearPnlAt(linear, S);
}

/** P&L by spot move (rows) and vol shift (columns), valued at `at`. */
export function scenarioMatrix(legs: PricedLeg[], spot: number, at: number, linear: readonly Linear[] = []): number[][] {
  return SCENARIO_MOVES.map((mv) => SCENARIO_SHIFTS.map((sh) => bookPnlAt(legs, spot * (1 + mv), { spot, at, ivShift: sh }, linear)));
}

export const worstOf = (m: number[][]): number => Math.min(...m.flat());

/** x-range for the chart: around spot, widened to show breakevens and the legs' strikes. */
export function chartRange(spot: number, legs: PricedLeg[], breakevens: number[]): [number, number] {
  let lo = spot * 0.7;
  let hi = spot * 1.3;
  for (const l of legs) {
    lo = Math.min(lo, l.o.strike * 0.92);
    hi = Math.max(hi, l.o.strike * 1.08);
  }
  for (const b of breakevens) {
    if (b > spot * 0.3 && b < spot * 3) {
      lo = Math.min(lo, b * 0.94);
      hi = Math.max(hi, b * 1.06);
    }
  }
  return [Math.max(spot * 0.2, lo), Math.min(spot * 3, hi)];
}

export function firstExpiryMs(legs: PricedLeg[]): number {
  return legs.length ? Math.min(...legs.map((l) => expiryTime(l.o.expiration))) : 0;
}

export type StrategyGroup = 'Directional' | 'Volatility' | 'Range and time' | 'Coins you hold';
export const STRATEGY_GROUPS: StrategyGroup[] = ['Directional', 'Volatility', 'Range and time', 'Coins you hold'];

export interface StrategyInfo {
  kind: StrategyKind;
  name: string;
  blurb: string;
  group: StrategyGroup;
}

export const STRATEGIES: StrategyInfo[] = [
  { kind: 'bull-call', name: 'Bull call spread', blurb: 'Buy a call, sell a higher one. Cheaper than a call, profit capped.', group: 'Directional' },
  { kind: 'bear-put', name: 'Bear put spread', blurb: 'Buy a put, sell a lower one. Cheaper than a put, profit capped.', group: 'Directional' },
  { kind: 'straddle', name: 'Long straddle', blurb: 'Buy the ATM call and put. Profits from a big move either way.', group: 'Volatility' },
  { kind: 'strangle', name: 'Long strangle', blurb: 'Buy an OTM call and put. Cheaper than a straddle, needs a bigger move.', group: 'Volatility' },
  { kind: 'short-straddle', name: 'Short straddle', blurb: 'Sell the ATM call and put. Earns the premium if price stays put; unlimited risk both ways.', group: 'Volatility' },
  { kind: 'short-strangle', name: 'Short strangle', blurb: 'Sell an OTM call and put. Wider profit zone than a straddle; unlimited risk outside it.', group: 'Volatility' },
  { kind: 'butterfly', name: 'Call butterfly', blurb: 'Pays most if price settles at the middle strike. Small, defined risk.', group: 'Range and time' },
  { kind: 'iron-condor', name: 'Iron condor', blurb: 'Sell a strangle, buy wings. Earns if price stays in a range.', group: 'Range and time' },
  { kind: 'risk-reversal', name: 'Risk reversal', blurb: 'Long call funded by a short put. Bullish, with downside exposure.', group: 'Directional' },
  { kind: 'calendar', name: 'Calendar spread', blurb: 'Sell a near expiry, buy a later one at the same strike. Bets on time and vol.', group: 'Range and time' },
  { kind: 'protective-put', name: 'Protective put', blurb: 'Buy a put to floor losses on coins you hold.', group: 'Coins you hold' },
  { kind: 'covered-call', name: 'Covered call', blurb: 'Sell a call against coins you hold to earn premium.', group: 'Coins you hold' },
  { kind: 'collar', name: 'Collar', blurb: 'Long put paid for by a short call around coins you hold.', group: 'Coins you hold' },
];

/** Most liquid expiry that is at least a week out; falls back to the app default. */
export function strategyExpiry(expiries: ExpirySummary[]): string | null {
  const far = expiries.filter((e) => e.days >= 7);
  return far.length ? far.reduce((b, e) => (e.volumeUsd > b.volumeUsd ? e : b)).code : defaultExpiry(expiries);
}

/** Whole dollars with an explicit sign, for scenario cells and compact tables. */
export function usd(v: number, sign = true): string {
  const r = Math.round(v);
  return `${r < 0 ? '−' : sign && r > 0 ? '+' : ''}$${int(Math.abs(r))}`;
}

/** "Long 1 56,000 Put 27 Nov". */
export const legName = (l: Leg) => `${l.side === 1 ? 'Long' : 'Short'} ${+l.qty.toFixed(3)} ${legLabel(l.instrument)}`;

const TICKER = /\b(?:BTC|ETH)-\d{1,2}[A-Z]{3}\d{2}-\d+(?:\.\d+)?-[CP]\b/g;

/** Replaces exchange tickers (BTC-20NOV26-65000-P) in hedge text with the app's "65,000 Put 20 Nov". */
export const humanizeTickers = (text: string): string => text.replace(TICKER, (t) => legLabel(t));

/** A subset of a book valued on its own: the whole book, one leg, or a hedge idea. */
export interface BookPart {
  id: string;
  name: string;
  legs: PricedLeg[];
  linear: readonly Linear[];
  /** Line colour token when drawn over the payoff. */
  color: string;
}

/** Each leg of the book as a part: options in their call/put colour, the underlying in the foreground colour. */
export function bookParts(options: PricedLeg[], perps: PricedLinear[]): BookPart[] {
  return [
    ...perps.map((l) => ({ id: l.instrument, name: legName(l), legs: [], linear: [toLinear(l)], color: 'var(--muted)' })),
    ...options.map((l) => ({ id: l.instrument, name: legName(l), legs: [l], linear: [], color: l.o.option_type === 'call' ? 'var(--call)' : 'var(--put)' })),
  ];
}
