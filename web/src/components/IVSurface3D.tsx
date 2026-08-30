import { useState, useEffect, useMemo, useCallback, useRef, lazy, Suspense } from 'react';
import axios from 'axios';
import type { IVSurfaceData, IVPoint } from '../types';
import './IVSurface3D.css';

// OPTIMIZATION: Lazy load Plotly (saves ~3MB from initial bundle)
const Plot = lazy(() => 
  import('react-plotly.js')
    .then(module => {
      console.log('[IVSurface3D] ✓ Plotly loaded successfully');
      return module;
    })
    .catch(error => {
      console.error('[IVSurface3D] ✗ Failed to load Plotly:', error);
      throw error;
    })
);

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:8080';

type Underlying = 'BTC' | 'ETH';

interface SurfaceData {
  x: number[];
  y: number[];
  z: number[][];
  minIV: number;
  maxIV: number;
}

// OPTIMIZATION: Enhanced plot configuration for better performance
const PLOT_CONFIG = {
  displayModeBar: true,
  displaylogo: false,
  responsive: true,
  scrollZoom: false,
  // Remove expensive hover operations
  modeBarButtonsToRemove: ['pan2d', 'select2d', 'lasso2d', 'autoScale2d', 'hoverClosest3d'] as any,
  // Optimize canvas performance
  toImageButtonOptions: {
    format: 'png' as const,
    filename: 'iv-surface',
    height: 1080,
    width: 1920,
    scale: 1
  }
};

const PLOT_STYLE = { width: '100%', height: '100%' } as const;

const CAMERA_POSITION = { eye: { x: 1.5, y: 1.5, z: 1.3 } } as const;

// Shared axis styling
const AXIS_STYLE = {
  gridcolor: '#444',
  showbackground: true,
  backgroundcolor: '#1a1a1a',
  tickfont: { size: 10, color: '#999' },
} as const;

// OPTIMIZATION: Cache for surface data to avoid recomputation
const surfaceCache = new Map<string, SurfaceData>();

// OPTIMIZATION: Generate cache key from points (lightweight hash with collision resistance)
function getCacheKey(points: IVPoint[] | undefined): string {
  if (!points || points.length === 0) return 'empty';
  
  // Sample 5 points + include min/max ranges to reduce collision risk
  const first = points[0];
  const last = points[points.length - 1];
  const mid = points[Math.floor(points.length / 2)];
  const q1 = points[Math.floor(points.length / 4)];
  const q3 = points[Math.floor(3 * points.length / 4)];
  
  // Include moneyness and days range for better discrimination
  const minMoneyness = Math.min(...points.map(p => p.moneyness));
  const maxMoneyness = Math.max(...points.map(p => p.moneyness));
  const minDays = Math.min(...points.map(p => p.days_to_expiry));
  const maxDays = Math.max(...points.map(p => p.days_to_expiry));
  
  return `${points.length}-${first?.iv ?? 0}-${q1?.iv ?? 0}-${mid?.iv ?? 0}-${q3?.iv ?? 0}-${last?.iv ?? 0}-${minMoneyness.toFixed(2)}-${maxMoneyness.toFixed(2)}-${minDays}-${maxDays}`;
}

// Extract duplicate surface building logic with caching
function buildSurfaceData(points: IVPoint[] | undefined): SurfaceData | null {
  if (!points || points.length === 0) return null;

  // OPTIMIZATION: Check cache first
  const cacheKey = getCacheKey(points);
  if (surfaceCache.has(cacheKey)) {
    return surfaceCache.get(cacheKey)!;
  }

  // Group by days_to_expiry (rows)
  const dayGroups = new Map<number, IVPoint[]>();
  const moneynessSet = new Set<number>();

  points.forEach(p => {
    const day = Math.round(p.days_to_expiry);
    const moneyness = Math.round(p.moneyness * 1000) / 1000;

    if (!dayGroups.has(day)) {
      dayGroups.set(day, []);
    }
    dayGroups.get(day)!.push(p);
    moneynessSet.add(moneyness);
  });

  const sortedDays = Array.from(dayGroups.keys()).sort((a, b) => a - b);
  const sortedMoneyness = Array.from(moneynessSet).sort((a, b) => a - b);

  // Build Z matrix
  const z: number[][] = [];
  let minIV = Infinity;
  let maxIV = -Infinity;

  sortedDays.forEach(day => {
    const row: number[] = [];
    const dayPoints = dayGroups.get(day)!;

    sortedMoneyness.forEach(m => {
      const point = dayPoints.find(p =>
        Math.abs(Math.round(p.moneyness * 1000) / 1000 - m) < 0.001
      );
      if (point) {
        row.push(point.iv);
        minIV = Math.min(minIV, point.iv);
        maxIV = Math.max(maxIV, point.iv);
      } else {
        row.push(NaN);
      }
    });
    z.push(row);
  });

  const result = { x: sortedMoneyness, y: sortedDays, z, minIV, maxIV };

  // OPTIMIZATION: Cache result (limit cache size to prevent memory leak)
  if (surfaceCache.size >= 10) {
    const firstKey = surfaceCache.keys().next().value;
    if (firstKey) {
      surfaceCache.delete(firstKey);
    }
  }
  surfaceCache.set(cacheKey, result);

  return result;
}

// Create plot layout (memoized to avoid recreation)
function createPlotLayout(zRange: number[]) {
  return {
    autosize: true,
    scene: {
      xaxis: {
        title: { text: 'Moneyness (K/S)', font: { size: 12, color: '#e0e0e0' } },
        ...AXIS_STYLE,
      },
      yaxis: {
        title: { text: 'Days to Expiry', font: { size: 12, color: '#e0e0e0' } },
        ...AXIS_STYLE,
      },
      zaxis: {
        title: { text: 'IV (%)', font: { size: 12, color: '#e0e0e0' } },
        ...AXIS_STYLE,
        range: zRange,
      },
      camera: CAMERA_POSITION,
      bgcolor: '#0a0a0a',
    },
    paper_bgcolor: '#0a0a0a',
    plot_bgcolor: '#0a0a0a',
    font: {
      color: '#e0e0e0',
      family: 'monospace',
    },
    margin: { l: 0, r: 0, t: 0, b: 0 },
  };
}

export function IVSurface3D() {
  const [underlying, setUnderlying] = useState<Underlying>('BTC');
  const [data, setData] = useState<IVSurfaceData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // OPTIMIZATION: Track plot refs for proper cleanup
  const plotRefsRef = useRef<Set<HTMLElement>>(new Set());

  // OPTIMIZATION: Adaptive grid size based on device capabilities
  const gridSize = useMemo(() => {
    const dpr = window.devicePixelRatio || 1;
    // Lower resolution on high-DPI displays to maintain performance
    return dpr > 1.5 ? 20 : 25;
  }, []);

  // OPTIMIZATION: Track abort controller for request cancellation
  const abortControllerRef = useRef<AbortController | null>(null);

  const fetchSurface = useCallback(async (asset: Underlying) => {
    // Cancel any pending request
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }

    // Create new abort controller for this request
    abortControllerRef.current = new AbortController();

    setLoading(true);
    setError(null);

    try {
      const response = await axios.get<IVSurfaceData>(
        `${API_URL}/api/iv-surface/${asset}`,
        {
          params: {
            interpolate: true,
            grid_size: gridSize, // OPTIMIZATION: Use adaptive grid size
            min_moneyness: 0.8,
            max_moneyness: 1.2,
            min_days: 7,
            max_days: 90,
          },
          signal: abortControllerRef.current.signal, // OPTIMIZATION: Allow request cancellation
          timeout: 10000, // OPTIMIZATION: 10s timeout for faster failure detection
        }
      );

      setData(response.data);
      setError(null);
    } catch (err) {
      // Don't show error if request was cancelled
      if (axios.isCancel(err)) {
        console.log('Request cancelled');
        return;
      }

      if (axios.isAxiosError(err)) {
        setError(err.response?.data?.error || err.message);
      } else {
        setError('Failed to fetch IV surface: ' + (err as Error).message);
      }
    } finally {
      setLoading(false);
      abortControllerRef.current = null;
    }
  }, [gridSize]);

  useEffect(() => {
    fetchSurface(underlying);
  }, [underlying, fetchSurface]);

  // OPTIMIZATION: Improved Plotly cleanup to prevent memory leaks
  useEffect(() => {
    return () => {
      // OPTIMIZATION: Cancel any pending requests
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }

      // Cleanup tracked plot elements
      plotRefsRef.current.forEach((el) => {
        try {
          // @ts-ignore - Plotly is available globally
          if (window.Plotly && el) {
            window.Plotly.purge(el);
          }
        } catch (err) {
          console.warn('Failed to purge Plotly:', err);
        }
      });
      plotRefsRef.current.clear();

      // Fallback: cleanup any remaining plots
      const plotElements = document.querySelectorAll('.js-plotly-plot');
      plotElements.forEach((el) => {
        try {
          // @ts-ignore
          if (window.Plotly && el instanceof HTMLElement) {
            window.Plotly.purge(el);
          }
        } catch (err) {
          // Silent fail on cleanup
        }
      });

      // Clear surface cache on unmount
      surfaceCache.clear();
    };
  }, []);

  // Build surface data (single function, called twice with different data)
  const callsSurfaceData = useMemo(() => buildSurfaceData(data?.calls), [data?.calls]);
  const putsSurfaceData = useMemo(() => buildSurfaceData(data?.puts), [data?.puts]);

  // Common z-axis range
  const zRange = useMemo(() => {
    if (!callsSurfaceData && !putsSurfaceData) return [0, 100];

    const minIV = Math.min(
      callsSurfaceData?.minIV ?? Infinity,
      putsSurfaceData?.minIV ?? Infinity
    );
    const maxIV = Math.max(
      callsSurfaceData?.maxIV ?? -Infinity,
      putsSurfaceData?.maxIV ?? -Infinity
    );

    return [
      Math.floor(minIV / 10) * 10,
      Math.ceil(maxIV / 10) * 10
    ];
  }, [callsSurfaceData, putsSurfaceData]);

  // Memoize layout to avoid recreation
  const plotLayout = useMemo(() => createPlotLayout(zRange), [zRange]);

  // OPTIMIZATION: Suspense fallback for lazy-loaded Plotly
  const PlotlyFallback = () => {
    console.log('[IVSurface3D] Showing Plotly fallback...');
    return (
      <div className="loading-spinner" style={{ color: '#fff', padding: '40px' }}>
        <div className="spinner"></div>
        <p>Loading 3D renderer...</p>
      </div>
    );
  };

  if (loading) {
    console.log('[IVSurface3D] In loading state');
    return (
      <div className="iv-surface-container">
        <div className="loading-spinner">
          <div className="spinner"></div>
          <p>Loading IV surface...</p>
        </div>
      </div>
    );
  }

  if (error) {
    console.error('[IVSurface3D] Error state:', error);
    return (
      <div className="dashboard-error">
        <h3>Failed to load IV surface</h3>
        <p>{error}</p>
        <button onClick={() => fetchSurface(underlying)}>Retry</button>
      </div>
    );
  }

  if (!data || (!data.calls?.length && !data.puts?.length)) {
    return (
      <div className="iv-surface-container">
        <div className="no-data-message">
          <h3>No IV data available</h3>
          <p>Market may be closed or data is stale for {underlying}.</p>
          <button onClick={() => fetchSurface(underlying)}>Refresh</button>
        </div>
      </div>
    );
  }

  if (data.spot_price <= 0) {
    return (
      <div className="dashboard-error">
        <h3>Invalid Data</h3>
        <p>Invalid spot price. Check market connection.</p>
        <button onClick={() => fetchSurface(underlying)}>Retry</button>
      </div>
    );
  }

  console.log('[IVSurface3D] Rendering surface. Calls:', callsSurfaceData ? 'OK' : 'NULL', 'Puts:', putsSurfaceData ? 'OK' : 'NULL');
  
  return (
    <div className="iv-surface-container">
      <div className="iv-surface-header">
        <div className="header-main">
          <h2>Implied Volatility Surface&nbsp;–&nbsp;{underlying}</h2>
          <div className="controls">
            <div className="control-group">
              <label htmlFor="iv-underlying-select">Underlying:</label>
              <select
                id="iv-underlying-select"
                value={underlying}
                onChange={e => setUnderlying(e.target.value as Underlying)}
              >
                <option value="BTC">BTC</option>
                <option value="ETH">ETH</option>
              </select>
            </div>
            <button
              className="refresh-button"
              onClick={() => fetchSurface(underlying)}
              disabled={loading}
              title="Refresh IV surface data"
            >
              {loading ? '⟳ Refreshing...' : '↻ Refresh'}
            </button>
          </div>
        </div>
      </div>

      <div className="surface-info">
        <span><strong>SPOT</strong> ${data.spot_price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
        <span><strong>LAST UPDATE</strong> {new Date(data.last_update).toLocaleTimeString('en-US', { hour12: false })}</span>
        <span><strong>DATA POINTS</strong> Calls: {data.calls.length} | Puts: {data.puts.length}</span>
      </div>

      <div className="info-banner">
        <span className="info-icon">▸</span>
        <div className="info-text">
          <strong>SURFACE GUIDE:</strong> X-axis = Moneyness (Strike/Spot ratio, 1.0 = ATM), Y-axis = Days to expiration, Z-axis (height/color) = Implied Volatility %.<br />
          Compare call vs put volatility surfaces side-by-side.
        </div>
      </div>

      <div className="dual-plot-container">
        {/* OPTIMIZATION: Wrap plots in Suspense for lazy loading */}
        <Suspense fallback={<PlotlyFallback />}>
          <div className="plot-half">
            <h3>Calls</h3>
            {callsSurfaceData && (
              <Plot
                data={[
                  {
                    type: 'surface' as const,
                    x: callsSurfaceData.x,
                    y: callsSurfaceData.y,
                    z: callsSurfaceData.z,
                    colorscale: 'Viridis',
                    colorbar: { title: { text: 'IV (%)' } },
                    hovertemplate:
                      '<b>Moneyness:</b> %{x:.3f}<br>' +
                      '<b>Days:</b> %{y:.0f}<br>' +
                      '<b>IV:</b> %{z:.2f}%<br>' +
                      '<extra></extra>',
                  },
                ]}
                layout={plotLayout}
                config={PLOT_CONFIG}
                style={PLOT_STYLE}
                useResizeHandler={true}
              />
            )}
          </div>

          <div className="plot-half">
            <h3>Puts</h3>
            {putsSurfaceData && (
              <Plot
                data={[
                  {
                    type: 'surface' as const,
                    x: putsSurfaceData.x,
                    y: putsSurfaceData.y,
                    z: putsSurfaceData.z,
                    colorscale: 'Viridis',
                    colorbar: { title: { text: 'IV (%)' } },
                    hovertemplate:
                      '<b>Moneyness:</b> %{x:.3f}<br>' +
                      '<b>Days:</b> %{y:.0f}<br>' +
                      '<b>IV:</b> %{z:.2f}%<br>' +
                      '<extra></extra>',
                  },
                ]}
                layout={plotLayout}
                config={PLOT_CONFIG}
                style={PLOT_STYLE}
                useResizeHandler={true}
              />
            )}
          </div>
        </Suspense>
      </div>
    </div>
  );
}
