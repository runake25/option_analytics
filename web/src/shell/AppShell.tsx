import { Suspense, useEffect } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useWorkspace } from '../store/workspace';
import { ErrorBoundary, ErrorPanel } from '../ui/ErrorBoundary';
import { SkeletonRows } from '../ui/primitives';
import { Toast } from '../ui/Toast';
import { CommandPalette } from './CommandPalette';
import { Rail } from './Rail';
import { ShortcutsDialog } from './ShortcutsDialog';
import { StatusBar } from './StatusBar';
import { TopBar } from './TopBar';
import { useGlobalHotkeys } from './useHotkeys';

/**
 * Development-only crash switch for testing the error boundaries: `?__crash` (or `?__crash=page`) throws inside the
 * page area, `?__crash=shell` throws in the shell itself. Compiled out of production builds.
 */
function DevCrash({ at }: { at: 'page' | 'shell' }) {
  const { search } = useLocation();
  if (import.meta.env.DEV) {
    const v = new URLSearchParams(search).get('__crash');
    if (v !== null && (v === at || (at === 'page' && (v === '' || v === '1')))) throw new Error(`Test crash (${at}) from the ?__crash flag`);
  }
  return null;
}

/**
 * The routed page, inside its own error boundary: a crash keeps the shell and clears when the path changes. Moving to
 * another page fades the new one in; moving within a page (another contract, a query change) does not.
 */
function PageOutlet() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  return (
    <ErrorBoundary resetKey={pathname} fallback={(p) => <ErrorPanel {...p} scope="page" onHome={() => navigate('/')} />}>
      <Suspense fallback={<SkeletonRows rows={14} />}>
        <DevCrash at="page" />
        <div key={pathname.split('/')[1]} className="od-page-in h-full min-h-0">
          <Outlet />
        </div>
      </Suspense>
    </ErrorBoundary>
  );
}

/**
 * Frame for every page:
 *   top bar (underlying, headline vols, active book, ⌘K, theme)
 *   rail | page
 *   status bar (feed health)
 * Pages fill the remaining space and manage their own scrolling.
 */
export function AppShell() {
  useGlobalHotkeys();
  const theme = useWorkspace((s) => s.prefs.theme);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#141621' : '#eceef4');
  }, [theme]);

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-accent focus:px-2 focus:py-1 focus:text-accent-fg">
        Skip to content
      </a>
      <DevCrash at="shell" />
      <TopBar />
      <div className="flex min-h-0 flex-1 max-md:flex-col">
        <Rail />
        <main id="main" className="min-h-0 min-w-0 flex-1 overflow-clip">
          <PageOutlet />
        </main>
      </div>
      <StatusBar />
      <CommandPalette />
      <ShortcutsDialog />
      <Toast />
    </div>
  );
}
