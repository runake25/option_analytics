import { useEffect } from 'react';

/**
 * Hook to prevent Performance API memory leaks from charting libraries
 * 
 * PROBLEM:
 * - Recharts, Plotly, and other chart libraries create performance marks/measures on every render
 * - These accumulate in browser memory (can grow 10-30 MB/hour in live dashboards)
 * - Browser doesn't auto-cleanup these entries
 * 
 * SOLUTION:
 * - Periodically clears performance.getEntries() to prevent memory leaks
 * - Safe to call frequently (browser recreates entries as needed)
 * 
 * USE IN:
 * - App.tsx (global cleanup)
 * - HistoricalChart.tsx (heavy Recharts usage)
 * - PnLGraph.tsx (real-time charting)
 * - PerformanceDashboard.tsx (multiple charts)
 * - IVSurface3D.tsx (3D rendering with Plotly)
 * 
 * @param intervalMs - Cleanup interval in milliseconds (default: 30000)
 * 
 * @example
 * // In App.tsx (global)
 * usePerformanceCleanup(5000); // Every 5s for high-frequency dashboards
 * 
 * @example
 * // In chart components
 * export function HistoricalChart() {
 *   usePerformanceCleanup(30000); // Every 30s for individual charts
 *   return <LineChart ... />;
 * }
 */
export function usePerformanceCleanup(intervalMs: number = 30000) {
  useEffect(() => {
    // Clear immediately on mount
    if (typeof performance !== 'undefined') {
      performance.clearMarks();
      performance.clearMeasures();
    }

    // Set up periodic cleanup
    const cleanup = setInterval(() => {
      if (typeof performance !== 'undefined') {
        try {
          // Clear all performance marks
          performance.clearMarks();
          
          // Clear all performance measures
          performance.clearMeasures();
          
          // Optional: Clear resource timing entries if they accumulate
          // Uncomment if you see PerformanceResourceTiming leaks too
          // if (performance.clearResourceTimings) {
          //   performance.clearResourceTimings();
          // }
          
          console.debug('[Performance Cleanup] Cleared performance entries');
        } catch (error) {
          console.warn('[Performance Cleanup] Error clearing performance entries:', error);
        }
      }
    }, intervalMs);

    // Cleanup on unmount
    return () => {
      clearInterval(cleanup);
      if (typeof performance !== 'undefined') {
        performance.clearMarks();
        performance.clearMeasures();
      }
    };
  }, [intervalMs]);
}
