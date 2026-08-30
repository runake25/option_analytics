import { useMemo, memo } from 'react';
import {
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  ResponsiveContainer,
  Area,
  ComposedChart
} from 'recharts';
import type { SelectedOption } from '../utils/pnlCalculator';
import {
  generatePnLCurve,
  findBreakevens,
  calculateCurrentPnL
} from '../utils/pnlCalculator';
import './PnLGraph.css';

interface PnLGraphProps {
  selectedOptions: SelectedOption[];
  currentPrice: number;
  underlying: string;
}

// Extract static configurations outside component to prevent recreation
const CHART_MARGIN = { top: 20, right: 30, left: 20, bottom: 20 };
const GRID_STROKE_DASHARRAY = "3 3";
const GRID_STROKE_COLOR = "#333";
const AXIS_STROKE = "#888";
const AXIS_TICK_FILL = "#888";
const ZERO_LINE_STROKE = "#666";
const CURRENT_PRICE_STROKE = "#3b82f6";
const BREAKEVEN_STROKE = "#fbbf24";
const PNL_LINE_STROKE = "#fff";

// Memoize tooltip content style (created once per module load)
const TOOLTIP_CONTENT_STYLE = {
  backgroundColor: '#1a1a1a',
  border: '1px solid #444',
  borderRadius: '6px',
  color: '#fff'
};

// Memoize label styles
const AXIS_LABEL_STYLE = { fill: '#ccc' };

// Gradient definitions component (memoized separately)
const ChartGradients = memo(function ChartGradients() {
  return (
    <defs>
      <linearGradient id="profitGradient" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#4ade80" stopOpacity={0.4} />
        <stop offset="100%" stopColor="#4ade80" stopOpacity={0.1} />
      </linearGradient>
      <linearGradient id="lossGradient" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#f87171" stopOpacity={0.1} />
        <stop offset="100%" stopColor="#f87171" stopOpacity={0.4} />
      </linearGradient>
    </defs>
  );
});

// Memoize formatter functions (prevent recreation on each render)
const xAxisTickFormatter = (val: number) => `$${Math.round(val).toLocaleString()}`;
const yAxisTickFormatter = (val: number) => `$${val.toLocaleString()}`;
const tooltipLabelFormatter = (label: string | number) =>
  `Price: $${Number(label).toLocaleString()}`;

// Tooltip formatter with proper typing
const tooltipFormatter = (value: number, name: string) => {
  // Filter out area fills from tooltip
  if (name === 'profit_area' || name === 'loss_area') return null;
  return [`$${value.toFixed(2)}`, name];
};

// Area dataKey functions (stable references)
const profitAreaDataKey = (d: { pnl: number }) => (d.pnl > 0 ? d.pnl : 0);
const lossAreaDataKey = (d: { pnl: number }) => (d.pnl < 0 ? d.pnl : 0);

// Single graph component for one underlying
interface SingleGraphProps {
  options: SelectedOption[];
  currentPrice: number;
  underlying: string;
  showTitle?: boolean;
}

const SinglePnLGraph = memo(function SinglePnLGraph({
  options,
  currentPrice,
  underlying,
  showTitle = true
}: SingleGraphProps) {
  // Generate PnL curve data
  const curve = useMemo(
    () => generatePnLCurve(options, currentPrice),
    [options, currentPrice]
  );

  // Find breakeven points
  const breakevens = useMemo(() => findBreakevens(curve), [curve]);

  // Calculate current PnL
  const currentPnL = useMemo(() => calculateCurrentPnL(options), [options]);

  // Memoize count
  const optionsCount = options.length;

  // Memoize current price label (prevents string concatenation on each render)
  const currentPriceLabel = useMemo(
    () => ({ value: 'Current', position: 'top' as const, fill: CURRENT_PRICE_STROKE, fontSize: 12 }),
    []
  );

  // Memoize breakeven label (stable reference)
  const breakevenLabel = useMemo(
    () => ({ value: 'BE', position: 'top' as const, fill: BREAKEVEN_STROKE, fontSize: 12 }),
    []
  );

  // Memoize X-axis label (prevent recreation)
  const xAxisLabel = useMemo(
    () => ({
      value: `${underlying} Price ($)`,
      position: 'bottom' as const,
      offset: 0,
      style: AXIS_LABEL_STYLE
    }),
    [underlying]
  );

  // Memoize Y-axis label (stable reference)
  const yAxisLabel = useMemo(
    () => ({
      value: 'PnL ($)',
      angle: -90,
      position: 'insideLeft' as const,
      style: AXIS_LABEL_STYLE
    }),
    []
  );

  // Memoize breakeven display strings (only recalculate when breakevens change)
  const breakevenDisplay = useMemo(
    () => breakevens.map((be) => `$${Math.round(be).toLocaleString()}`).join(', '),
    [breakevens]
  );

  // Early return for no data
  if (curve.length === 0) {
    return null;
  }

  return (
    <div className="pnl-graph-container">
      {showTitle && (
        <div className="pnl-header">
          <h3>{underlying} Portfolio PnL at Expiration</h3>
          <p className="subtitle">
            {optionsCount} {underlying} option{optionsCount !== 1 ? 's' : ''} selected
          </p>
        </div>
      )}

      <ResponsiveContainer width="100%" height={400}>
        <ComposedChart data={curve} margin={CHART_MARGIN}>
          <ChartGradients />

          <CartesianGrid strokeDasharray={GRID_STROKE_DASHARRAY} stroke={GRID_STROKE_COLOR} />

          <XAxis
            dataKey="underlyingPrice"
            stroke={AXIS_STROKE}
            tick={{ fill: AXIS_TICK_FILL }}
            label={xAxisLabel}
            tickFormatter={xAxisTickFormatter}
          />

          <YAxis
            stroke={AXIS_STROKE}
            tick={{ fill: AXIS_TICK_FILL }}
            label={yAxisLabel}
            tickFormatter={yAxisTickFormatter}
          />

          <Tooltip
            contentStyle={TOOLTIP_CONTENT_STYLE}
            formatter={tooltipFormatter}
            labelFormatter={tooltipLabelFormatter}
          />

          {/* Zero line */}
          <ReferenceLine y={0} stroke={ZERO_LINE_STROKE} strokeWidth={2} />

          {/* Current price line */}
          <ReferenceLine
            x={currentPrice}
            stroke={CURRENT_PRICE_STROKE}
            strokeWidth={2}
            label={currentPriceLabel}
          />

          {/* Breakeven lines */}
          {breakevens.map((be, idx) => (
            <ReferenceLine
              key={`breakeven-${be}-${idx}`}
              x={be}
              stroke={BREAKEVEN_STROKE}
              strokeDasharray="5 5"
              strokeWidth={2}
              label={breakevenLabel}
            />
          ))}

          {/* Profit area */}
          <Area
            type="monotone"
            dataKey={profitAreaDataKey}
            fill="url(#profitGradient)"
            stroke="none"
            isAnimationActive={false}
            name="profit_area"
            legendType="none"
          />

          {/* Loss area */}
          <Area
            type="monotone"
            dataKey={lossAreaDataKey}
            fill="url(#lossGradient)"
            stroke="none"
            isAnimationActive={false}
            name="loss_area"
            legendType="none"
          />

          {/* PnL line */}
          <Line
            type="monotone"
            dataKey="pnl"
            stroke={PNL_LINE_STROKE}
            strokeWidth={1.5}
            dot={false}
            isAnimationActive={false}
            name="PnL"
          />
        </ComposedChart>
      </ResponsiveContainer>

      {/* Summary stats */}
      <div className="pnl-summary">
        <div className="pnl-stat">
          <span className="label">Current PnL:</span>
          <span className={`value ${currentPnL >= 0 ? 'profit' : 'loss'}`}>
            ${currentPnL.toFixed(2)}
          </span>
        </div>

        {breakevens.length > 0 && (
          <div className="pnl-stat">
            <span className="label">Breakeven:</span>
            <span className="value">{breakevenDisplay}</span>
          </div>
        )}

        <div className="pnl-stat">
          <span className="label">Options Selected:</span>
          <span className="value">{optionsCount}</span>
        </div>
      </div>
    </div>
  );
});

// Main PnLGraph component that handles multiple underlyings
export const PnLGraph = memo(function PnLGraph({
  selectedOptions,
  currentPrice,
  underlying
}: PnLGraphProps) {
  // Group options by underlying
  const optionsByUnderlying = useMemo(() => {
    const groups: Record<string, SelectedOption[]> = {};
    selectedOptions.forEach(opt => {
      if (!groups[opt.underlying]) {
        groups[opt.underlying] = [];
      }
      groups[opt.underlying].push(opt);
    });
    return groups;
  }, [selectedOptions]);

  // Get list of underlyings
  const underlyings = useMemo(() => Object.keys(optionsByUnderlying).sort(), [optionsByUnderlying]);
  const hasMixedUnderlyings = underlyings.length > 1;

  // Get current prices for each underlying (from WebSocket context via options)
  const pricesByUnderlying = useMemo(() => {
    const prices: Record<string, number> = {};
    selectedOptions.forEach(opt => {
      if (!prices[opt.underlying]) {
        prices[opt.underlying] = opt.underlying_price;
      }
    });
    return prices;
  }, [selectedOptions]);

  // Early return for no data
  if (selectedOptions.length === 0) {
    return (
      <div className="pnl-graph-container">
        <h3>Portfolio PnL at Expiration</h3>
        <p className="no-data">No options selected</p>
      </div>
    );
  }

  // If mixed underlyings, render separate graphs
  if (hasMixedUnderlyings) {
    return (
      <div className="pnl-graphs-wrapper">
        <div className="pnl-mixed-header">
          <h3>Portfolio PnL at Expiration</h3>
          <p className="subtitle mixed-warning">
            ⚠️ Mixed underlyings detected - showing separate graphs for each
          </p>
        </div>
        <div className="pnl-graphs-grid">
          {underlyings.map(und => (
            <SinglePnLGraph
              key={und}
              options={optionsByUnderlying[und]}
              currentPrice={pricesByUnderlying[und] || 0}
              underlying={und}
              showTitle={true}
            />
          ))}
        </div>
      </div>
    );
  }

  // Single underlying - render single graph
  return (
    <SinglePnLGraph
      options={selectedOptions}
      currentPrice={currentPrice}
      underlying={underlying}
      showTitle={true}
    />
  );
}, (prevProps, nextProps) => {
  // Custom comparison function for memo
  if (prevProps.currentPrice !== nextProps.currentPrice) return false;
  if (prevProps.underlying !== nextProps.underlying) return false;
  if (prevProps.selectedOptions.length !== nextProps.selectedOptions.length) return false;

  // Deep comparison of selected options
  return prevProps.selectedOptions.every((prevOpt, idx) => {
    const nextOpt = nextProps.selectedOptions[idx];
    return (
      prevOpt.instrument_name === nextOpt.instrument_name &&
      prevOpt.quantity === nextOpt.quantity &&
      prevOpt.mark_price_usd === nextOpt.mark_price_usd &&
      prevOpt.strike === nextOpt.strike &&
      prevOpt.underlying === nextOpt.underlying
    );
  });
});
