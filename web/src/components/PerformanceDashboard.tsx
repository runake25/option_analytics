import { useEffect, useState, useCallback, useMemo, memo } from 'react';
import axios from 'axios';
import { LineChart, Line, ResponsiveContainer, YAxis } from 'recharts';
import type { MetricsData } from '../types';
import './PerformanceDashboard.css';
import { isMobile } from '../utils/deviceDetect';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:8080';
const METRICS_REFRESH_INTERVAL = 1000; // 1 second for real-time monitoring
const MAX_HISTORY_POINTS = 60; // Keep last 60 points (1 minute at 1s interval)

interface HistoryPoint {
  time: number;
  p99: number;
  queueUtil: number;
  freshness: number;
  goroutines: number;
}

type HealthStatus = 'healthy' | 'warning' | 'critical';

// Health check functions
const getLatencyHealth = (p99: number, p50: number): HealthStatus => {
  // Handle no data case
  if (p99 === 0 || p50 === 0) return 'healthy';
  
  const ratio = p99 / p50;
  if (p99 > 10000 || ratio > 20) return 'critical'; // P99 > 10ms or 20x P50
  if (p99 > 2000 || ratio > 10) return 'warning';   // P99 > 2ms or 10x P50
  return 'healthy';
};

const getGCHealth = (pauseMs: number): HealthStatus => {
  if (pauseMs > 10) return 'critical'; // > 10ms GC pause
  if (pauseMs > 5) return 'warning';   // > 5ms GC pause
  return 'healthy';
};

const getQueueHealth = (utilization: number): HealthStatus => {
  if (utilization > 80) return 'critical'; // > 80% queue full
  if (utilization > 50) return 'warning';  // > 50% queue full
  return 'healthy';
};

const getFreshnessHealth = (p99Us: number): HealthStatus => {
  // Now measures OUR processing time (receive → complete), not Deribit's delay
  if (p99Us > 500000) return 'critical'; // > 500ms processing is slow
  if (p99Us > 200000) return 'warning';  // > 200ms is high
  return 'healthy'; // < 200ms is good
};

const getGoroutineHealth = (count: number): HealthStatus => {
  if (count > 200) return 'critical'; // Possible leak
  if (count > 100) return 'warning';  // High count
  return 'healthy';
};

// Memoized metric card component
interface MetricCardProps {
  label: string;
  value: string | number;
  subtitle: string;
  health?: HealthStatus;
}

const MetricCard = memo(({ label, value, subtitle, health }: MetricCardProps) => (
  <div className={`metric-card ${health || ''}`}>
    <div className="metric-content">
      <h3>{label}</h3>
      <div className="metric-value">{value}</div>
      <div className="metric-details"><span>{subtitle}</span></div>
    </div>
  </div>
));

MetricCard.displayName = 'MetricCard';

// Sparkline component for trend visualization
interface SparklineProps {
  data: HistoryPoint[];
  dataKey: keyof HistoryPoint;
  color: string;
  height?: number;
}

const Sparkline = memo(({ data, dataKey, color, height = 40 }: SparklineProps) => {
  if (data.length < 2) return null;

  return (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart data={data}>
        <YAxis hide domain={['auto', 'auto']} />
        <Line
          type="monotone"
          dataKey={dataKey}
          stroke={color}
          strokeWidth={2}
          dot={false}
          isAnimationActive={false}
        />
      </LineChart>
    </ResponsiveContainer>
  );
});

Sparkline.displayName = 'Sparkline';

// Metric card with sparkline
interface MetricCardWithChartProps extends MetricCardProps {
  sparklineData?: HistoryPoint[];
  sparklineKey?: keyof HistoryPoint;
  sparklineColor?: string;
}

const MetricCardWithChart = memo(({
  label,
  value,
  subtitle,
  health,
  sparklineData,
  sparklineKey,
  sparklineColor = '#8884d8'
}: MetricCardWithChartProps) => (
  <div className={`metric-card ${health || ''}`}>
    <div className="metric-content">
      <h3>{label}</h3>
      <div className="metric-value">{value}</div>
      <div className="metric-details"><span>{subtitle}</span></div>
      {sparklineData && sparklineKey && sparklineData.length > 1 && (
        <div className="metric-sparkline">
          <Sparkline
            data={sparklineData}
            dataKey={sparklineKey}
            color={sparklineColor}
          />
        </div>
      )}
    </div>
  </div>
));

MetricCardWithChart.displayName = 'MetricCardWithChart';

export function PerformanceDashboard() {
  // Mobile fallback: Performance tab requires desktop
  if (isMobile()) {
    return (
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: '60vh',
        padding: '40px 20px',
        textAlign: 'center',
        color: '#888'
      }}>
        <div>
          <div style={{ fontSize: '3rem', marginBottom: '20px' }}>📊</div>
          <h2 style={{ color: '#ff8c00', marginBottom: '10px' }}>Desktop Only</h2>
          <p>Performance metrics are optimized for desktop viewing.</p>
          <p style={{ fontSize: '0.9rem', marginTop: '20px' }}>
            Please visit on a desktop browser for the full experience.
          </p>
        </div>
      </div>
    );
  }

  // OPTIMIZATION: Single state object to batch updates (1 render instead of 4)
  const [state, setState] = useState<{
    metrics: MetricsData | null;
    loading: boolean;
    error: string | null;
    lastUpdate: Date | null;
    history: HistoryPoint[];
    retryDelay: number;
    consecutiveErrors: number;
  }>({
    metrics: null,
    loading: true,
    error: null,
    lastUpdate: null,
    history: [],
    retryDelay: METRICS_REFRESH_INTERVAL,
    consecutiveErrors: 0,
  });

  const { metrics, loading, error, lastUpdate, history, retryDelay } = state;
  
  // Calculate warmup time based on server uptime (not component mount)
  const warmupSecondsLeft = metrics && metrics.uptime_seconds < 10 
    ? Math.ceil(10 - metrics.uptime_seconds) 
    : 0;

  const fetchMetrics = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await axios.get<MetricsData>(`${API_URL}/api/metrics`, { signal });

      // OPTIMIZATION: Single state update = single render (was 4 renders)
      setState(prev => {
        const newPoint: HistoryPoint = {
          time: Date.now(),
          p99: response.data.latency.p99_us,
          queueUtil: response.data.worker_pool.queue_utilization,
          freshness: response.data.data_freshness.p99_us / 1000,
          goroutines: response.data.go_runtime.num_goroutine,
        };

        return {
          metrics: response.data,
          loading: false,
          error: null,
          lastUpdate: new Date(),
          history: [...prev.history, newPoint].slice(-MAX_HISTORY_POINTS),
          retryDelay: METRICS_REFRESH_INTERVAL, // Reset on success
          consecutiveErrors: 0, // Reset error count
        };
      });
    } catch (err) {
      if (axios.isCancel(err) || (err as Error).name === 'CanceledError') return;

      // Show network error without retry countdown (consistent with other tabs)
      const errorMessage = axios.isAxiosError(err)
        ? (err.response?.data?.error || err.message)
        : 'Failed to fetch metrics: ' + (err as Error).message;

      setState(prev => {
        const newErrorCount = prev.consecutiveErrors + 1;
        // Exponential backoff: 1s, 2s, 4s, 8s, max 30s (still retries, just doesn't show countdown)
        const newDelay = Math.min(
          METRICS_REFRESH_INTERVAL * Math.pow(2, newErrorCount),
          30000
        );

        return {
          ...prev,
          loading: false,
          error: errorMessage, // Just show the error, no countdown
          consecutiveErrors: newErrorCount,
          retryDelay: newDelay,
        };
      });
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchMetrics(controller.signal);

    // OPTIMIZATION: Use dynamic retry delay (exponential backoff on errors)
    const interval = setInterval(
      () => fetchMetrics(controller.signal),
      retryDelay
    );

    return () => {
      controller.abort();
      clearInterval(interval);
    };
  }, [fetchMetrics, retryDelay]);

  // Calculate overall system health
  const overallHealth = useMemo((): HealthStatus => {
    if (!metrics) return 'healthy';

    const checks = [
      getLatencyHealth(metrics.latency.p99_us, metrics.latency.p50_us),
      getGCHealth(metrics.go_runtime.gc_pause_ms),
      getQueueHealth(metrics.worker_pool.queue_utilization),
      getFreshnessHealth(metrics.data_freshness.p99_us),
    ];

    if (checks.some(h => h === 'critical')) return 'critical';
    if (checks.some(h => h === 'warning')) return 'warning';
    return 'healthy';
  }, [metrics]);

  if (loading) {
    return (
      <div className="dashboard-loading">
        <div className="spinner"></div>
        <p>Loading metrics...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="dashboard-error">
        <h3>Error Loading Metrics</h3>
        <p>{error}</p>
        <button 
          onClick={() => {
            setState(prev => ({ ...prev, loading: true, error: null }));
            fetchMetrics();
          }}
          disabled={loading}
        >
          {loading ? 'Retrying...' : 'Retry'}
        </button>
      </div>
    );
  }

  if (!metrics) return null;

  const formatBytes = (bytes: number) => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${(bytes / Math.pow(k, i)).toFixed(2)} ${sizes[i]}`;
  };

  const formatTime = (date: Date) => {
    return date.toLocaleTimeString('en-US', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  };

  const formatDate = (date: Date) => {
    return date.toLocaleDateString('en-US', {
      month: 'short',
      day: '2-digit',
      year: 'numeric'
    }).toUpperCase();
  };

  return (
    <div className="performance-dashboard">
      <div className="dashboard-header">
        <h1>METRICS TERMINAL</h1>
        {lastUpdate && (
          <div className="market-time">
            {formatDate(lastUpdate)} {formatTime(lastUpdate)}
          </div>
        )}
        <div className="status">
          <span className={`status-indicator ${overallHealth}`}></span>
          <span>
            {overallHealth === 'healthy' ? 'OPERATIONAL' :
              overallHealth === 'warning' ? 'DEGRADED' :
                'CRITICAL'}
          </span>
        </div>
        {lastUpdate && (
          <div className="last-update">
            REFRESH: {(retryDelay / 1000).toFixed(1)}s
          </div>
        )}
      </div>

      {/* Hero Section: Critical Metrics with Health Indicators */}
      <div className="hero-section">
        <div className={`metric-hero ${overallHealth}`}>
          <div className="metric-label">System Status</div>
          <div className="metric-value-hero">
            {overallHealth === 'healthy' ? 'Healthy' :
              overallHealth === 'warning' ? 'Degraded' :
                'Critical'}
          </div>
        </div>
        <div className={`metric-hero ${warmupSecondsLeft > 0 ? 'healthy' : getLatencyHealth(metrics.latency.p99_us, metrics.latency.p50_us)}`}>
          <div className="metric-label">P99 Latency</div>
          <div className="metric-value-hero">
            {warmupSecondsLeft > 0 
              ? `Warming up... ${warmupSecondsLeft}s`
              : metrics.latency.count > 0 
                ? `${metrics.latency.p99_us.toFixed(0)} μs` 
                : 'No data'}
          </div>
        </div>
        <div className={`metric-hero ${getQueueHealth(metrics.worker_pool.queue_utilization)}`}>
          <div className="metric-label">Queue Utilization</div>
          <div className="metric-value-hero">
            {metrics.worker_pool.queue_utilization.toFixed(1)}%
          </div>
        </div>
        <div className={`metric-hero ${metrics.data_freshness.count > 0
          ? getFreshnessHealth(metrics.data_freshness.p99_us)
          : 'healthy'
          }`}>
          <div className="metric-label">Processing Latency</div>
          <div className="metric-value-hero">
            {metrics.data_freshness.count > 0
              ? `${(metrics.data_freshness.p99_us / 1000).toFixed(1)} ms`
              : 'N/A'}
          </div>
        </div>
      </div>

      <div className="metrics-section">
        <h2 className="section-title">WORKER POOL</h2>
        <div className="metrics-grid">
          <MetricCardWithChart
            label="Queue Utilization"
            value={`${metrics.worker_pool.queue_utilization.toFixed(1)}%`}
            subtitle={`${metrics.worker_pool.queue_depth} / ${metrics.worker_pool.queue_capacity}`}
            sparklineData={history}
            sparklineKey="queueUtil"
            sparklineColor={
              getQueueHealth(metrics.worker_pool.queue_utilization) === 'critical' ? '#ff0000' :
                getQueueHealth(metrics.worker_pool.queue_utilization) === 'warning' ? '#ffaa00' : '#00ff00'
            }
          />
          <MetricCard
            label="Active Workers"
            value={`${metrics.worker_pool.active_workers} / ${metrics.worker_pool.total_workers}`}
            subtitle={
              metrics.worker_pool.peak_active_workers > 0
                ? `Peak: ${metrics.worker_pool.peak_active_workers} (${((metrics.worker_pool.peak_active_workers / metrics.worker_pool.total_workers) * 100).toFixed(0)}%)`
                : metrics.worker_pool.total_processed > 0
                ? `${metrics.worker_pool.total_processed.toLocaleString()} processed`
                : 'No activity'
            }
          />
          <MetricCard
            label="Avg Processing Time"
            value={
              metrics.worker_pool.total_processed > 0
                ? `${metrics.worker_pool.avg_processing_us.toFixed(0)} μs`
                : 'N/A'
            }
            subtitle={`${metrics.worker_pool.total_processed.toLocaleString()} processed`}
          />
        </div>
      </div>

      <div className="metrics-section">
        <h2 className="section-title">DATA FRESHNESS</h2>
        <div className="metrics-grid">
          <MetricCardWithChart
            label="Processing Latency (P99)"
            value={
              metrics.data_freshness.count > 0
                ? `${(metrics.data_freshness.p99_us / 1000).toFixed(1)} ms`
                : 'N/A'
            }
            subtitle={
              metrics.data_freshness.count > 0
                ? 'Network receive → Complete'
                : 'Waiting for data...'
            }
            sparklineData={history}
            sparklineKey="freshness"
            sparklineColor="#0099ff"
          />
          <MetricCard
            label="P50 (Median)"
            value={
              metrics.data_freshness.count > 0
                ? `${(metrics.data_freshness.p50_us / 1000).toFixed(1)} ms`
                : 'N/A'
            }
            subtitle="Typical processing time"
          />
          <MetricCard
            label="Sample Count"
            value={metrics.data_freshness.count.toLocaleString()}
            subtitle="Data points tracked"
          />
        </div>
      </div>

      <div className="metrics-section">
        <h2 className="section-title">APPLICATION LATENCY</h2>
        <div className="metrics-grid">
          <MetricCardWithChart
            label="p99"
            value={`${metrics.latency.p99_us.toFixed(0)} μs`}
            subtitle="99th percentile"
            sparklineData={history}
            sparklineKey="p99"
            sparklineColor={
              getLatencyHealth(metrics.latency.p99_us, metrics.latency.p50_us) === 'critical' ? '#ff0000' :
                getLatencyHealth(metrics.latency.p99_us, metrics.latency.p50_us) === 'warning' ? '#ffaa00' : '#00ff00'
            }
          />
          <MetricCard
            label="p50 (Median)"
            value={`${metrics.latency.p50_us.toFixed(0)} μs`}
            subtitle="50th percentile"
          />
          <MetricCard
            label="p95"
            value={`${metrics.latency.p95_us.toFixed(0)} μs`}
            subtitle="95th percentile"
          />
          <MetricCard
            label="p99.9 (Tail)"
            value={`${metrics.latency.p999_us.toFixed(0)} μs`}
            subtitle="99.9th percentile"
          />
          <MetricCard
            label="Mean Latency"
            value={`${metrics.latency.mean_us.toFixed(0)} μs`}
            subtitle="Average processing time"
          />
          <MetricCard
            label="Throughput"
            value={`${metrics.latency.throughput_per_sec.toFixed(1)}/s`}
            subtitle={`${metrics.latency.count} samples`}
          />
        </div>
      </div>

      <div className="metrics-section">
        <h2 className="section-title">GO RUNTIME</h2>
        <div className="metrics-grid">
          <MetricCardWithChart
            label="Total Goroutines"
            value={metrics.go_runtime.num_goroutine}
            subtitle={getGoroutineHealth(metrics.go_runtime.num_goroutine) === 'healthy' ? 'Healthy' : 'Possible leak'}
            sparklineData={history}
            sparklineKey="goroutines"
            sparklineColor={
              getGoroutineHealth(metrics.go_runtime.num_goroutine) === 'critical' ? '#ff0000' :
                getGoroutineHealth(metrics.go_runtime.num_goroutine) === 'warning' ? '#ffaa00' : '#00ff00'
            }
          />
          <MetricCard
            label="GC Pause"
            value={`${metrics.go_runtime.gc_pause_ms.toFixed(2)} ms`}
            subtitle="Last garbage collection"
          />
          <MetricCard
            label="GC Frequency"
            value={`${metrics.go_runtime.gc_frequency.toFixed(2)}/min`}
            subtitle={`${metrics.go_runtime.num_gc} total runs`}
          />
          <MetricCard
            label="Heap Usage"
            value={`${metrics.go_runtime.heap_usage_percent.toFixed(1)}%`}
            subtitle={formatBytes(metrics.go_runtime.heap_inuse)}
          />
          <MetricCard
            label="Heap Allocated"
            value={formatBytes(metrics.go_runtime.heap_alloc)}
            subtitle="Current allocation"
          />
          <MetricCard
            label="Alloc Rate"
            value={`${metrics.go_runtime.alloc_rate_mb_sec.toFixed(2)} MB/s`}
            subtitle="Memory allocation speed"
          />
          <MetricCard
            label="GC CPU Usage"
            value={`${(metrics.go_runtime.gc_cpu_fraction * 100).toFixed(2)}%`}
            subtitle="CPU time spent in GC"
          />
        </div>
      </div>
    </div>
  );
}
