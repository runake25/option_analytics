import { BrowserRouter, Routes, Route, NavLink } from 'react-router-dom';
import { useState, useEffect, useRef, lazy, Suspense } from 'react';
import './App.css';
import { OptionsTable } from './components/OptionsTable';
import { TableSkeleton } from './components/TableSkeleton';
import './components/TableSkeleton.css';
import { usePerformanceCleanup } from './hooks/usePerformanceCleanup';
import { WebSocketProvider, useWebSocketContext } from './contexts/WebSocketContext';
import { PreferencesProvider } from './contexts/PreferencesContext';

// Lazy load heavy components
const PerformanceDashboard = lazy(() => import('./components/PerformanceDashboard').then(m => ({ default: m.PerformanceDashboard })));
const IVSurface3D = lazy(() => import('./components/IVSurface3D').then(m => ({ default: m.IVSurface3D })));
const OptionDetail = lazy(() => import('./pages/OptionDetail'));

function SpotPrices() {
  const { indexPrices } = useWebSocketContext();
  const [showPulse, setShowPulse] = useState(false);
  const prevPricesRef = useRef({ BTC: 0, ETH: 0 });

  useEffect(() => {
    // Trigger pulse animation when prices change
    if (
      (indexPrices.BTC > 0 && indexPrices.BTC !== prevPricesRef.current.BTC) ||
      (indexPrices.ETH > 0 && indexPrices.ETH !== prevPricesRef.current.ETH)
    ) {
      setShowPulse(true);
      const timer = setTimeout(() => setShowPulse(false), 600);
      prevPricesRef.current = { BTC: indexPrices.BTC, ETH: indexPrices.ETH };
      return () => clearTimeout(timer);
    }
  }, [indexPrices]);

  return (
    <div className="spot-prices">
      <div className="spot-price-item">
        <span className="spot-label">BTC</span>
        <span className="spot-value">
          {indexPrices.BTC > 0 ? `$${indexPrices.BTC.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—'}
        </span>
      </div>
      <div className="spot-price-item">
        <span className="spot-label">ETH</span>
        <span className="spot-value">
          {indexPrices.ETH > 0 ? `$${indexPrices.ETH.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—'}
        </span>
      </div>
      <div className={`update-indicator ${showPulse ? 'pulse' : ''}`} title="Live updates">
        <div className="update-dot"></div>
      </div>
    </div>
  );
}

function OptionsTableWithSkeleton() {
  const { options } = useWebSocketContext();
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [showTable, setShowTable] = useState(false);

  // Mark as loaded once we have data
  useEffect(() => {
    if (options.length > 0) {
      setHasLoadedOnce(true);
    }
  }, [options.length]);

  // Timeout: show table after 1 second even if no WebSocket data
  // This allows OptionsTable to use its own API fallback
  useEffect(() => {
    const timer = setTimeout(() => {
      console.log('[OptionsTableWithSkeleton] Timeout - showing table');
      setShowTable(true);
    }, 1000);

    return () => clearTimeout(timer);
  }, []);

  // Show skeleton only briefly while waiting
  const isLoading = !hasLoadedOnce && options.length === 0 && !showTable;

  if (isLoading) {
    return <TableSkeleton rows={10} />;
  }

  return <OptionsTable />;
}

function AppContent() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  return (
    <BrowserRouter>
      <div className="app">
        {mobileMenuOpen && (
          <div
            className="mobile-menu-overlay"
            onClick={() => setMobileMenuOpen(false)}
          />
        )}

        <nav className="app-nav">
          <button
            className="mobile-menu-toggle"
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            aria-label="Toggle menu"
          >
            ☰
          </button>

          <div className={`nav-left ${mobileMenuOpen ? 'mobile-open' : ''}`}>
            <NavLink
              to="/"
              end
              className="nav-link"
              onClick={() => setMobileMenuOpen(false)}
            >
              <span className="nav-icon">📊</span>
              <span>Options</span>
            </NavLink>
            <NavLink
              to="/performance"
              className="nav-link"
              onClick={() => setMobileMenuOpen(false)}
            >
              <span className="nav-icon">⚡</span>
              <span>Performance</span>
            </NavLink>
            <NavLink
              to="/iv-surface"
              className="nav-link"
              onClick={() => setMobileMenuOpen(false)}
            // Prevent prefetch - only load plotly when user actually clicks
            >
              <span className="nav-icon">📈</span>
              <span>IV Surface</span>
            </NavLink>
          </div>
          <SpotPrices />
        </nav>

        <Suspense fallback={<TableSkeleton rows={10} />}>
          <Routes>
            <Route path="/" element={<OptionsTableWithSkeleton />} />
            <Route path="/performance" element={<PerformanceDashboard />} />
            <Route path="/iv-surface" element={<IVSurface3D />} />
            <Route path="/option/:instrumentName" element={<OptionDetail />} />
          </Routes>
        </Suspense>
      </div>
    </BrowserRouter>
  );
}

function App() {
  // OPTIMIZATION: Prevent Performance API memory leaks from Recharts and other libraries
  // Clears performance marks/measures every 5 seconds (was 30s, but 39k entries accumulated)
  usePerformanceCleanup(5000);

  return (
    <PreferencesProvider>
      <WebSocketProvider autoConnect={true}>
        <AppContent />
      </WebSocketProvider>
    </PreferencesProvider>
  );
}

export default App;
