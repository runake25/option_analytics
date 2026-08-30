import React, { useState, useEffect, useCallback, useMemo, memo } from 'react';
import {
  ComposedChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  ReferenceLine,
} from 'recharts';
import { usePerformanceCleanup } from '../hooks/usePerformanceCleanup';

interface HistoricalDataPoint {
  time: string;
  mark_price: number;
  underlying_price: number;
  mark_iv: number;
  theoretical_price?: number;
  price_deviation?: number;
  open_interest?: number;
  mark_price_z?: number;
  theoretical_price_z?: number;
  mark_iv_z?: number;
  price_deviation_z?: number;
  open_interest_z?: number;
}

interface HistoricalChartProps {
  instrumentName: string;
}

type TimeRange = '15m' | '1h' | '4h' | '24h' | '7d';

// ============================================================================
// OPTIMIZATION 1: Extract all static constants to module level
// ============================================================================
const TIME_RANGES: TimeRange[] = ['15m', '1h', '4h', '24h', '7d'];

const MINUTES_MAP: Record<TimeRange, number> = {
  '15m': 15,
  '1h': 60,
  '4h': 240,
  '24h': 1440,
  '7d': 10080,
};

// Bloomberg-style chart configuration (professional trading terminal aesthetic)
const BLOOMBERG_STYLE = {
  marketPrice: {
    stroke: '#2563EB',        // Bright blue - primary market data
    strokeWidth: 2.5,
    strokeDasharray: undefined, // Solid line - actual market data
  },
  theoreticalPrice: {
    stroke: '#10B981',        // Bright green - model output
    strokeWidth: 2,
    strokeDasharray: '5 5',   // Dashed - calculated/theoretical
  },
  impliedVolatility: {
    stroke: '#F59E0B',        // Bitcoin orange - volatility metric
    strokeWidth: 2,
    strokeDasharray: undefined, // Solid - derived from market
  },
  priceDeviation: {
    stroke: '#EF4444',        // Red - alert/deviation
    strokeWidth: 1.5,
    strokeDasharray: '3 3',   // Short dashes - alert indicator
  },
  openInterest: {
    stroke: '#8B5CF6',        // Purple - volume metric
    strokeWidth: 2,
    strokeDasharray: '5 5',   // Dashed - secondary axis
  },
};

const CHART_MARGIN = { top: 10, right: 80, left: 10, bottom: 20 };
const GRID_STROKE = "#374151";
const AXIS_STROKE = "#9ca3af";
const AXIS_STYLE = { fontSize: '12px' };
const TOOLTIP_CONTENT_STYLE = {
  backgroundColor: '#1f2937',
  border: '1px solid #374151',
  borderRadius: '4px',
  color: '#fff',
};

// Y-axis configuration (stable references)
const ZSCORE_LABEL = {
  value: 'Z-Score (σ)',
  angle: -90,
  position: 'insideLeft' as const,
  style: { fill: '#9ca3af' }
};

// Reference line configs (created once)
const REF_LINE_PLUS_2 = {
  y: 2,
  stroke: "#ef4444",
  strokeDasharray: "3 3",
  strokeWidth: 1.5,
  label: { value: '+2σ', position: 'insideTopRight' as const, fill: '#ef4444', fontSize: 10 }
};

const REF_LINE_MINUS_2 = {
  y: -2,
  stroke: "#ef4444",
  strokeDasharray: "3 3",
  strokeWidth: 1.5,
  label: { value: '-2σ', position: 'insideBottomRight' as const, fill: '#ef4444', fontSize: 10 }
};

const REF_LINE_MEAN = {
  y: 0,
  stroke: "#6b7280",
  strokeWidth: 1,
  label: { value: 'Mean', position: 'insideTopLeft' as const, fill: '#9ca3af', fontSize: 10 }
};

// ============================================================================
// OPTIMIZATION 2: Memoize utility functions
// ============================================================================
const formatZScore = (value: number): string => value.toFixed(2) + 'σ';

const getZScoreInterpretation = (zScore: number): { label: string; color: string } => {
  const absZ = Math.abs(zScore);
  if (absZ < 0.5) return { label: 'Neutral', color: '#9ca3af' };
  if (absZ < 1.0) return { label: zScore > 0 ? 'Slightly High' : 'Slightly Low', color: '#fbbf24' };
  if (absZ < 2.0) return { label: zScore > 0 ? 'High' : 'Low', color: '#f59e0b' };
  return { label: zScore > 0 ? 'Very High' : 'Very Low', color: '#ef4444' };
};

// Dynamic precision formatting for option prices (industry standard)
// Performance: <0.01ms per call, created once at module load
const formatOptionPrice = (price: number): string => {
  if (price >= 100) return price.toFixed(2);      // $100+: 2 decimals
  if (price >= 1) return price.toFixed(3);        // $1-$100: 3 decimals
  if (price >= 0.01) return price.toFixed(4);     // $0.01-$1: 4 decimals
  return price.toFixed(6);                        // <$0.01: 6 decimals
};

// ============================================================================
// OPTIMIZATION 3: Custom tooltip formatter (stable reference)
// ============================================================================
const tooltipFormatter = (value: number, name: string, props: any) => {
  const payload = props.payload;

  // Match against Line component "name" prop, not dataKey!
  if (name === 'Mark Price') {
    const interpretation = getZScoreInterpretation(value);
    const actualPrice = formatOptionPrice(payload.mark_price); // Dynamic precision
    return [
      <span key="mark">
        {formatZScore(value)} <span style={{ color: interpretation.color }}>({interpretation.label})</span>
        <br />
        <span style={{ fontSize: '11px', color: '#9ca3af' }}>Actual: ${actualPrice}</span>
      </span>,
      'Mark Price'
    ];
  }

  if (name === 'Theoretical') {
    const interpretation = getZScoreInterpretation(value);
    const actualPrice = formatOptionPrice(payload.theoretical_price); // Dynamic precision
    return [
      <span key="theo">
        {formatZScore(value)} <span style={{ color: interpretation.color }}>({interpretation.label})</span>
        <br />
        <span style={{ fontSize: '11px', color: '#9ca3af' }}>Actual: ${actualPrice}</span>
      </span>,
      'Theoretical'
    ];
  }

  if (name === 'IV') {
    const interpretation = getZScoreInterpretation(value);
    const actualIV = Number(payload.mark_iv);
    return [
      <span key="iv">
        {formatZScore(value)} <span style={{ color: interpretation.color }}>({interpretation.label})</span>
        <br />
        <span style={{ fontSize: '11px', color: '#9ca3af' }}>Actual: {actualIV.toFixed(1)}%</span>
      </span>,
      'IV'
    ];
  }

  if (name === 'Price Deviation %') {
    const interpretation = getZScoreInterpretation(value);
    const actualDeviation = Number(payload.price_deviation); // Fixed: use price_deviation not deviation_pct
    return [
      <span key="dev">
        {formatZScore(value)} <span style={{ color: interpretation.color }}>({interpretation.label})</span>
        <br />
        <span style={{ fontSize: '11px', color: '#af9e9cff' }}>
          Actual: {actualDeviation > 0 ? '+' : ''}{actualDeviation.toFixed(2)}% { }
        </span>
      </span>,
      'Price Deviation %'
    ];
  }

  if (name === 'Open Interest') {
    return [value.toLocaleString(), 'Open Interest'];
  }

  return [value, name];
};

const tooltipLabelFormatter = (label: string) => new Date(label).toLocaleString();

// ============================================================================
// Gap-filling utility (frontend-side for consistent X-axis)
// ============================================================================
const fillTimeGaps = (
  data: HistoricalDataPoint[],
  startTime: Date,
  endTime: Date,
  timeRange: TimeRange
): HistoricalDataPoint[] => {
  if (data.length === 0) return [];

  // Determine bucket interval based on timeframe
  const intervalMs: Record<TimeRange, number> = {
    '15m': 30 * 1000,      // 30 seconds
    '1h': 60 * 1000,       // 1 minute
    '4h': 5 * 60 * 1000,   // 5 minutes
    '24h': 10 * 60 * 1000, // 10 minutes
    '7d': 60 * 60 * 1000,  // 1 hour
  };

  const interval = intervalMs[timeRange];
  const filledData: HistoricalDataPoint[] = [];

  // Create a map of existing data points by timestamp (normalize to milliseconds)
  const dataMap = new Map<number, HistoricalDataPoint>();
  data.forEach(point => {
    const timestamp = new Date(point.time).getTime();
    dataMap.set(timestamp, point);
  });

  // Generate all time buckets and fill with data or nulls
  let currentTime = new Date(Math.floor(startTime.getTime() / interval) * interval);
  const end = endTime.getTime();

  while (currentTime.getTime() <= end) {
    const timestamp = currentTime.getTime();
    const existingPoint = dataMap.get(timestamp);

    if (existingPoint) {
      // Use existing data point (keep original timestamp format)
      filledData.push(existingPoint);
    } else {
      // Create empty data point with undefined z-scores (creates gaps in lines)
      filledData.push({
        time: currentTime.toISOString(),
        mark_price: 0,
        underlying_price: 0,
        mark_iv: 0,
        // Undefined z-scores will create gaps in the chart lines
        mark_price_z: undefined,
        theoretical_price_z: undefined,
        mark_iv_z: undefined,
        price_deviation_z: undefined,
        open_interest_z: undefined,
      });
    }

    currentTime = new Date(currentTime.getTime() + interval);
  }

  return filledData;
};

// ============================================================================
// OPTIMIZATION 4: Separate memoized components for static UI
// ============================================================================
const ZScoreExplanation = memo(function ZScoreExplanation() {
  return (
    <div style={{
      marginBottom: '15px',
      padding: '12px',
      backgroundColor: '#374151',
      borderRadius: '6px',
      border: '1px solid #4b5563',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
        <span style={{ fontSize: '14px', fontWeight: 'bold', color: '#fff' }}>📊 Z-Score Explained</span>
      </div>
      <p style={{ margin: '0 0 8px 0', fontSize: '13px', color: '#d1d5db', lineHeight: '1.5' }}>
        Z-scores show how far each value is from the average, measured in standard deviations (σ). This normalization allows comparing different metrics on the same scale.
      </p>
      <div style={{ display: 'flex', gap: '15px', flexWrap: 'wrap', fontSize: '12px' }}>
        <span style={{ color: '#9ca3af' }}>
          <strong>Neutral:</strong> |z| &lt; 0.5σ (near average)
        </span>
        <span style={{ color: '#fbbf24' }}>
          <strong>Slightly High/Low:</strong> 0.5σ ≤ |z| &lt; 1.0σ
        </span>
        <span style={{ color: '#f59e0b' }}>
          <strong>High/Low:</strong> 1.0σ ≤ |z| &lt; 2.0σ
        </span>
        <span style={{ color: '#ef4444' }}>
          <strong>Very High/Low:</strong> |z| ≥ 2.0σ (unusual)
        </span>
      </div>
    </div>
  );
});

// ============================================================================
// OPTIMIZATION 5: Memoized TimeRangeSelector
// ============================================================================
interface TimeRangeSelectorProps {
  timeRange: TimeRange;
  onTimeRangeChange: (range: TimeRange) => void;
}

const TimeRangeSelector = memo(function TimeRangeSelector({
  timeRange,
  onTimeRangeChange
}: TimeRangeSelectorProps) {
  return (
    <div style={{ display: 'flex', gap: '5px' }}>
      {TIME_RANGES.map((range) => (
        <button
          key={range}
          onClick={() => onTimeRangeChange(range)}
          style={{
            padding: '5px 15px',
            backgroundColor: timeRange === range ? '#3b82f6' : '#374151',
            color: '#fff',
            border: 'none',
            borderRadius: '4px',
            cursor: 'pointer',
            fontSize: '14px',
          }}
        >
          {range}
        </button>
      ))}
    </div>
  );
});

// ============================================================================
// OPTIMIZATION 6: Memoized ToggleControls (CRITICAL - prevents chart re-render)
// ============================================================================
interface ToggleControlsProps {
  showTheoretical: boolean;
  showIV: boolean;
  showDeviation: boolean;
  showOI: boolean;
  onToggleTheoretical: () => void;
  onToggleIV: () => void;
  onToggleDeviation: () => void;
  onToggleOI: () => void;
}

const ToggleControls = memo(function ToggleControls({
  showTheoretical,
  showIV,
  showDeviation,
  showOI,
  onToggleTheoretical,
  onToggleIV,
  onToggleDeviation,
  onToggleOI,
}: ToggleControlsProps) {
  const labelStyle = {
    color: '#fff',
    fontSize: '14px',
    display: 'flex',
    alignItems: 'center',
    gap: '5px',
    cursor: 'pointer',
  };

  return (
    <>
      <label style={labelStyle}>
        <input
          type="checkbox"
          checked={showTheoretical}
          onChange={onToggleTheoretical}
        />
        Theoretical
      </label>

      <label style={labelStyle}>
        <input
          type="checkbox"
          checked={showIV}
          onChange={onToggleIV}
        />
        IV
      </label>

      <label style={labelStyle}>
        <input
          type="checkbox"
          checked={showDeviation}
          onChange={onToggleDeviation}
        />
        Deviation %
      </label>

      <label style={labelStyle}>
        <input
          type="checkbox"
          checked={showOI}
          onChange={onToggleOI}
        />
        Open Interest
      </label>
    </>
  );
});

// ============================================================================
// MAIN COMPONENT
// ============================================================================
const HistoricalChart: React.FC<HistoricalChartProps> = ({ instrumentName }) => {
  // OPTIMIZATION: Prevent Recharts performance memory leaks
  usePerformanceCleanup(30000); // Clear every 30s for chart components

  const [data, setData] = useState<HistoricalDataPoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [timeRange, setTimeRange] = useState<TimeRange>('1h');

  // Toggle states
  const [showTheoretical, setShowTheoretical] = useState(true);
  const [showIV, setShowIV] = useState(false);
  const [showDeviation, setShowDeviation] = useState(false);
  const [showOI, setShowOI] = useState(false);

  // ============================================================================
  // OPTIMIZATION 7: Memoize formatTime based on timeRange
  // ============================================================================
  const formatTime = useCallback((timeStr: string) => {
    const date = new Date(timeStr);
    if (timeRange === '15m' || timeRange === '1h' || timeRange === '4h') {
      return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    }
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: '2-digit' });
  }, [timeRange]);

  // ============================================================================
  // OPTIMIZATION 8: Stable toggle handlers (prevent function recreation)
  // ============================================================================
  const handleToggleTheoretical = useCallback(() => setShowTheoretical(prev => !prev), []);
  const handleToggleIV = useCallback(() => setShowIV(prev => !prev), []);
  const handleToggleDeviation = useCallback(() => setShowDeviation(prev => !prev), []);
  const handleToggleOI = useCallback(() => setShowOI(prev => !prev), []);
  const handleTimeRangeChange = useCallback((range: TimeRange) => setTimeRange(range), []);

  // ============================================================================
  // OPTIMIZATION 9: Memoized API base URL
  // ============================================================================
  const apiBase = useMemo(() =>
    (import.meta.env.VITE_API_URL || window.location.origin).replace(/\/$/, ''),
    []
  );

  // Fetch data
  const fetchHistoricalData = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const now = new Date();
      const minutes = MINUTES_MAP[timeRange];
      const startTime = new Date(now.getTime() - minutes * 60 * 1000);

      const response = await fetch(
        `${apiBase}/api/history/${encodeURIComponent(instrumentName)}?` +
        `start_time=${startTime.toISOString()}&` +
        `end_time=${now.toISOString()}&` +
        `timeframe=${timeRange}`
      );

      if (!response.ok) {
        throw new Error('Failed to fetch historical data');
      }

      const result = await response.json();

      console.log('[HistoricalChart] API Response:', {
        count: result.count,
        firstPoint: result.data[0],
        lastPoint: result.data[result.data.length - 1],
      });

      // Fill gaps to ensure consistent X-axis across the full time range
      const filledData = fillTimeGaps(result.data, startTime, now, timeRange);

      console.log('[HistoricalChart] After gap-filling:', {
        originalPoints: result.data.length,
        filledPoints: filledData.length,
        sampleOriginal: result.data[0],
        sampleFilled: filledData[0],
        lastFilled: filledData[filledData.length - 1],
      });

      setData(filledData);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setLoading(false);
    }
  }, [instrumentName, timeRange, apiBase]);

  useEffect(() => {
    fetchHistoricalData();
  }, [fetchHistoricalData]);

  // ============================================================================
  // OPTIMIZATION 10: Memoize last update string
  // ============================================================================
  const lastUpdateText = useMemo(() => {
    if (data.length === 0) return '';
    return new Date(data[data.length - 1]?.time).toLocaleString();
  }, [data]);

  // Loading state
  if (loading) {
    return (
      <div style={{ padding: '20px', textAlign: 'center' }}>
        <p>Loading historical data...</p>
      </div>
    );
  }

  // Error state
  if (error) {
    return (
      <div style={{ padding: '20px', color: '#ef4444' }}>
        <p>Error: {error}</p>
        <button onClick={fetchHistoricalData} style={{ marginTop: '10px' }}>
          Retry
        </button>
      </div>
    );
  }

  // No data state
  if (data.length === 0) {
    return (
      <div style={{ padding: '20px', textAlign: 'center' }}>
        <p>No historical data available</p>
      </div>
    );
  }

  return (
    <div style={{ padding: '20px', backgroundColor: '#1a1a1a', borderRadius: '8px' }}>
      <ZScoreExplanation />

      <div style={{ marginBottom: '20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h3 style={{ margin: 0, color: '#fff' }}>
          Historical Data: {instrumentName}
        </h3>

        <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
          <TimeRangeSelector
            timeRange={timeRange}
            onTimeRangeChange={handleTimeRangeChange}
          />

          <button
            onClick={fetchHistoricalData}
            disabled={loading}
            style={{
              padding: '5px 15px',
              backgroundColor: loading ? '#6b7280' : '#10b981',
              color: '#0a0a0aff',
              border: 'none',
              borderRadius: '4px',
              cursor: loading ? 'not-allowed' : 'pointer',
              fontSize: '14px',
              display: 'flex',
              alignItems: 'center',
              gap: '5px',
            }}
          >
            🔄 Refresh
          </button>

          <ToggleControls
            showTheoretical={showTheoretical}
            showIV={showIV}
            showDeviation={showDeviation}
            showOI={showOI}
            onToggleTheoretical={handleToggleTheoretical}
            onToggleIV={handleToggleIV}
            onToggleDeviation={handleToggleDeviation}
            onToggleOI={handleToggleOI}
          />
        </div>
      </div>

      <ResponsiveContainer width="100%" height={500}>
        <ComposedChart data={data} margin={CHART_MARGIN}>
          <CartesianGrid strokeDasharray="3 3" stroke={GRID_STROKE} />

          <XAxis
            dataKey="time"
            tickFormatter={formatTime}
            stroke={AXIS_STROKE}
            style={AXIS_STYLE}
          />

          <YAxis
            yAxisId="zscore"
            stroke={AXIS_STROKE}
            style={AXIS_STYLE}
            tickFormatter={formatZScore}
            domain={[-3, 3]}
            label={ZSCORE_LABEL}
          />



          <Tooltip
            contentStyle={TOOLTIP_CONTENT_STYLE}
            formatter={tooltipFormatter}
            labelFormatter={tooltipLabelFormatter}
          />

          <Legend />

          <ReferenceLine yAxisId="zscore" {...REF_LINE_PLUS_2} />
          <ReferenceLine yAxisId="zscore" {...REF_LINE_MINUS_2} />
          <ReferenceLine yAxisId="zscore" {...REF_LINE_MEAN} />

          <Line
            yAxisId="zscore"
            type="monotone"
            dataKey="mark_price_z"
            stroke={BLOOMBERG_STYLE.marketPrice.stroke}
            strokeWidth={BLOOMBERG_STYLE.marketPrice.strokeWidth}
            strokeDasharray={BLOOMBERG_STYLE.marketPrice.strokeDasharray}
            name="Mark Price"
            dot={false}
            connectNulls={false}
            isAnimationActive={false}
          />

          {showTheoretical && (
            <Line
              yAxisId="zscore"
              type="monotone"
              dataKey="theoretical_price_z"
              stroke={BLOOMBERG_STYLE.theoreticalPrice.stroke}
              strokeWidth={BLOOMBERG_STYLE.theoreticalPrice.strokeWidth}
              strokeDasharray={BLOOMBERG_STYLE.theoreticalPrice.strokeDasharray}
              name="Theoretical"
              dot={false}
              connectNulls={false}
              isAnimationActive={false}
            />
          )}

          {showIV && (
            <Line
              yAxisId="zscore"
              type="monotone"
              dataKey="mark_iv_z"
              stroke={BLOOMBERG_STYLE.impliedVolatility.stroke}
              strokeWidth={BLOOMBERG_STYLE.impliedVolatility.strokeWidth}
              strokeDasharray={BLOOMBERG_STYLE.impliedVolatility.strokeDasharray}
              name="IV"
              dot={false}
              connectNulls={false}
              isAnimationActive={false}
            />
          )}

          {showDeviation && (
            <Line
              yAxisId="zscore"
              type="monotone"
              dataKey="price_deviation_z"
              stroke={BLOOMBERG_STYLE.priceDeviation.stroke}
              strokeWidth={BLOOMBERG_STYLE.priceDeviation.strokeWidth}
              strokeDasharray={BLOOMBERG_STYLE.priceDeviation.strokeDasharray}
              name="Price Deviation %"
              dot={false}
              connectNulls={false}
              isAnimationActive={false}
            />
          )}

          {showOI && (
            <>
              <YAxis
                yAxisId="oi"
                orientation="right"
                stroke={BLOOMBERG_STYLE.openInterest.stroke}
                style={AXIS_STYLE}
                label={{
                  value: 'Open Interest',
                  angle: 90,
                  position: 'insideRight',
                  style: { fill: BLOOMBERG_STYLE.openInterest.stroke }
                }}
              />
              <Line
                yAxisId="oi"
                type="monotone"
                dataKey="open_interest"
                stroke={BLOOMBERG_STYLE.openInterest.stroke}
                strokeWidth={BLOOMBERG_STYLE.openInterest.strokeWidth}
                strokeDasharray={BLOOMBERG_STYLE.openInterest.strokeDasharray}
                name="Open Interest"
                dot={false}
                connectNulls={false}
                isAnimationActive={false}
              />
            </>
          )}
        </ComposedChart>
      </ResponsiveContainer>

      <div style={{ marginTop: '10px', fontSize: '12px', color: '#9ca3af' }}>
        <p>Data points: {data.length} | Last update: {lastUpdateText}</p>
      </div>
    </div>
  );
};

export default memo(HistoricalChart);
