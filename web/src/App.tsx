import { lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { WebSocketProvider } from './contexts/WebSocketContext';
import { AppShell } from './shell/AppShell';
import { ErrorBoundary, ErrorPanel } from './ui/ErrorBoundary';
import { MarketsPage } from './features/chain/MarketsPage';

// Markets is the landing page and ships in the main bundle; the rest load on first visit.
const VolPage = lazy(() => import('./features/vol/VolPage'));
const BuilderPage = lazy(() => import('./features/builder/BuilderPage'));
const OptionPage = lazy(() => import('./features/option/OptionPage'));
const SystemPage = lazy(() => import('./features/system/SystemPage'));
const GuidePage = lazy(() => import('./features/guide/GuidePage'));
const SettingsPage = lazy(() => import('./features/settings/SettingsPage'));

export default function App() {
  // Outer safety net: if even the shell fails to render, show the error panel full-screen instead of a blank page.
  // Pages have their own boundary inside the shell (AppShell), so they normally never reach this one.
  return (
    <ErrorBoundary fallback={(p) => <ErrorPanel {...p} scope="app" />}>
      <WebSocketProvider>
        <BrowserRouter>
          <Routes>
            <Route element={<AppShell />}>
              <Route index element={<MarketsPage />} />
              <Route path="vol" element={<VolPage />} />
              <Route path="builder" element={<BuilderPage />} />
              <Route path="option/:instrumentName" element={<OptionPage />} />
              <Route path="system" element={<SystemPage />} />
              <Route path="guide" element={<GuidePage />} />
              <Route path="settings" element={<SettingsPage />} />
              {/* Old links keep working. */}
              <Route path="iv-surface" element={<Navigate to="/vol" replace />} />
              <Route path="volatility" element={<Navigate to="/vol" replace />} />
              <Route path="performance" element={<Navigate to="/system" replace />} />
              <Route path="desk" element={<Navigate to="/builder?view=books" replace />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </WebSocketProvider>
    </ErrorBoundary>
  );
}
