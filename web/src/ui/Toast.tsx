import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useWorkspace } from '../store/workspace';
import { modShortcut } from './platform';
import { Button, Kbd } from './primitives';

/**
 * Notice after workspace changes, with Undo when the change can be reverted. A new toast replaces the current one in
 * place; it simply appears and goes, and it goes when the page changes. It sits just under the top bar on a phone (the
 * cart sheet, the payoff axis and the bottom nav all live at the bottom) and above the status and selection bars on a
 * desktop.
 */
export function Toast() {
  const toast = useWorkspace((s) => s.toast);
  const dismiss = useWorkspace((s) => s.dismissToast);
  const undo = useWorkspace((s) => s.undo);
  const { pathname } = useLocation();
  // The id on screen before this render: a toast raised together with the route change belongs to the new page.
  const before = useRef<number | null>(null);
  useEffect(() => {
    if (useWorkspace.getState().toast?.id === before.current) dismiss();
  }, [pathname, dismiss]);
  useEffect(() => {
    before.current = toast?.id ?? null;
  });
  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(dismiss, toast.undo ? 6000 : 3500);
    return () => window.clearTimeout(id);
  }, [toast, dismiss]);
  if (!toast) return null;
  return (
    <div
      key={toast.id}
      role="status"
      aria-live="polite"
      className="od-pop-in fixed inset-x-0 bottom-16 z-50 mx-auto flex w-fit max-w-[min(560px,92vw)] items-center gap-3 rounded-md border border-line-strong bg-pop py-1.5 pr-1.5 pl-3 text-[13px] shadow-pop max-md:top-14 max-md:bottom-auto"
    >
      <span className="line-clamp-2 min-w-0">{toast.text}</span>
      {toast.undo && (
        <Button size="sm" onClick={undo}>
          Undo <Kbd className="max-sm:hidden">{modShortcut('Z')}</Kbd>
        </Button>
      )}
    </div>
  );
}
