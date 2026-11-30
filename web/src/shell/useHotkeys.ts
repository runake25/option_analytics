import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useUi } from '../store/ui';
import { useWorkspace } from '../store/workspace';
import { isTyping } from '../ui/util';

/** Pages reachable with "g" then a letter. Also listed in the shortcuts dialog. */
export const GO_KEYS: Array<{ key: string; path: string; label: string }> = [
  { key: 'm', path: '/', label: 'Markets (chain)' },
  { key: 'v', path: '/vol', label: 'Volatility' },
  { key: 'b', path: '/builder', label: 'Builder' },
  { key: 'd', path: '/builder?view=books', label: 'All books' },
  { key: 's', path: '/settings', label: 'Settings' },
];

/**
 * Global keyboard shortcuts:
 *   ⌘K / Ctrl+K or /   command palette        ?        shortcuts help
 *   g then m/v/b/d/s     go to a page           1 / 2    BTC / ETH
 *   ⌘Z / Ctrl+Z        undo the last builder change
 * Page-level keys (chain navigation, buy/sell) are registered by the pages themselves.
 */
export function useGlobalHotkeys() {
  const navigate = useNavigate();
  useEffect(() => {
    let goUntil = 0;
    const onKey = (e: KeyboardEvent) => {
      const ui = useUi.getState();
      const ws = useWorkspace.getState();
      const mod = e.metaKey || e.ctrlKey;
      // A modal dialog (e.g. the shortcuts help, a confirm) owns the keyboard: no global keys fire
      // under it, and the palette must not stack on top of it. The palette itself may toggle off.
      const t = e.target instanceof Element ? e.target : null;
      const inDialog = !!t?.closest('dialog, [role="dialog"]') || !!document.querySelector('dialog[open]');
      if (mod && e.key.toLowerCase() === 'k') {
        if (inDialog && !ui.paletteOpen) return;
        e.preventDefault();
        if (!e.repeat) ui.setPalette(!ui.paletteOpen);
        return;
      }
      if (inDialog || isTyping(e.target) || ui.paletteOpen || ui.shortcutsOpen) return;
      if (mod && !e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (!e.repeat) ws.undo();
        return;
      }
      if (mod || e.altKey || e.repeat) return;
      if (Date.now() < goUntil) {
        goUntil = 0;
        const hit = GO_KEYS.find((g) => g.key === e.key.toLowerCase());
        if (hit) {
          e.preventDefault();
          navigate(hit.path);
        }
        return;
      }
      switch (e.key) {
        case '/':
          e.preventDefault();
          ui.setPalette(true);
          break;
        case '?':
          e.preventDefault();
          ui.setShortcuts(true);
          break;
        case 'g':
          goUntil = Date.now() + 1200;
          break;
        case '1':
          ws.setPref('underlying', 'BTC');
          break;
        case '2':
          ws.setPref('underlying', 'ETH');
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate]);
}
