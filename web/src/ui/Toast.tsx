import { useEffect } from 'react';
import { useWorkspace } from '../store/workspace';
import { modShortcut } from './platform';
import { Button, Kbd } from './primitives';

/**
 * Bottom-centre notice after workspace changes, with Undo when the change can be reverted. A new toast replaces the
 * current one in place; it simply appears and goes.
 */
export function Toast() {
  const toast = useWorkspace((s) => s.toast);
  const dismiss = useWorkspace((s) => s.dismissToast);
  const undo = useWorkspace((s) => s.undo);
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
      className="od-pop-in fixed bottom-9 left-1/2 z-50 flex max-w-[min(560px,92vw)] -translate-x-1/2 items-center gap-3 rounded-md border border-line-strong bg-pop py-1.5 pr-1.5 pl-3 text-[13px] shadow-pop max-md:bottom-16"
    >
      <span className="truncate">{toast.text}</span>
      {toast.undo && (
        <Button size="sm" onClick={undo}>
          Undo <Kbd className="max-sm:hidden">{modShortcut('Z')}</Kbd>
        </Button>
      )}
    </div>
  );
}
