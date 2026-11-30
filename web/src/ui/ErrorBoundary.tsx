import { Component, useId, useState, type ErrorInfo, type ReactNode } from 'react';
import { useWorkspace } from '../store/workspace';
import { Button } from './primitives';
import { cx } from './util';

/*
 * Render-error safety net. Two layers (see App.tsx and shell/AppShell.tsx):
 *   - around the whole app, so even a crashing shell shows a way out instead of a blank page;
 *   - around the routed page, so a crashing page keeps the rail and top bar and clears on navigation.
 * A lazy page chunk that fails to download (the app was rebuilt or redeployed while the tab was open)
 * reloads the page once by itself; if that does not help the panel offers the reload.
 */

/** "Failed to fetch dynamically imported module", Safari's "Importing a module script failed", webpack-style ChunkLoadError. */
function isChunkLoadError(e: unknown): boolean {
  const err = e as { name?: unknown; message?: unknown } | null;
  const msg = typeof err?.message === 'string' ? err.message : '';
  return err?.name === 'ChunkLoadError' || /dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk [\w-]+ failed/i.test(msg);
}

const AUTO_RELOAD_KEY = 'od.chunkReload';
/** One automatic reload per this window; a second failure inside it shows the panel instead of looping. */
const AUTO_RELOAD_WINDOW_MS = 60_000;

/** Reloads once for a failed chunk. Returns false when it already tried recently or cannot remember that it did. */
function autoReloadOnce(): boolean {
  try {
    const last = Number(sessionStorage.getItem(AUTO_RELOAD_KEY));
    if (last && Date.now() - last < AUTO_RELOAD_WINDOW_MS) return false;
    sessionStorage.setItem(AUTO_RELOAD_KEY, String(Date.now()));
  } catch {
    return false; // no session storage: never reload automatically, it could loop
  }
  window.location.reload();
  return true;
}

function toError(e: unknown): Error {
  if (e instanceof Error) return e;
  return new Error(typeof e === 'string' ? e : 'Unknown error');
}

export interface FallbackProps {
  error: Error;
  componentStack?: string;
}

/**
 * Catches render errors below it and shows `fallback`. A change of `resetKey` (the route path) clears the error,
 * so navigating away from a crashed page recovers without remounting healthy pages on every navigation.
 */
export class ErrorBoundary extends Component<{ children: ReactNode; fallback: (p: FallbackProps) => ReactNode; resetKey?: string }, { error: Error | null; componentStack?: string; reloading: boolean }> {
  state: { error: Error | null; componentStack?: string; reloading: boolean } = { error: null, reloading: false };

  static getDerivedStateFromError(error: unknown) {
    return { error: toError(error) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    const reloading = isChunkLoadError(error) && autoReloadOnce();
    this.setState({ componentStack: info.componentStack ?? undefined, reloading });
  }

  componentDidUpdate(prev: { resetKey?: string }) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null, componentStack: undefined, reloading: false });
  }

  render() {
    const { error, componentStack, reloading } = this.state;
    if (!error) return this.props.children;
    if (reloading) return <p className="p-6 text-center text-[13px] text-muted">Loading the latest version…</p>;
    return this.props.fallback({ error, componentStack });
  }
}

const localDate = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function saveFile(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function workspaceKey(): string {
  try {
    return useWorkspace.persist.getOptions().name ?? 'od.workspace.v1';
  } catch {
    return 'od.workspace.v1';
  }
}

/**
 * Saves the stored workspace as a file, removes it and reloads. A readable workspace is saved in the backup
 * format (Settings → Import backup restores it); an unreadable one is saved verbatim for manual recovery.
 * Returns what happened, for the confirmation line.
 */
function backupAndReset(): string {
  const key = workspaceKey();
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(key);
  } catch {
    /* storage blocked: nothing to back up or clear */
  }
  let note = 'Nothing was saved in this browser, so there was nothing to back up.';
  if (raw !== null) {
    let state: unknown = null;
    try {
      state = (JSON.parse(raw) as { state?: unknown })?.state ?? null;
    } catch {
      state = null;
    }
    if (state && typeof state === 'object') {
      saveFile(`options-desk-workspace-${localDate()}.json`, JSON.stringify({ app: 'options-desk', version: 1, exportedAt: new Date().toISOString(), ...state }, null, 2), 'application/json');
      note = 'Backup downloaded. Restore it later with Import backup on the Settings page.';
    } else {
      saveFile(`options-desk-workspace-unreadable-${localDate()}.txt`, raw, 'text/plain');
      note = 'The saved workspace was unreadable; its raw contents were downloaded as a text file.';
    }
  }
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
  // Give the download a moment to start before the page goes away.
  window.setTimeout(() => window.location.reload(), 900);
  return `${note} Resetting and reloading…`;
}

/**
 * The calm error panel both boundaries show. `scope` words it for a page (the shell is still there) or the whole app.
 * `onHome` goes to Markets; without it a plain link reloads at the root.
 */
export function ErrorPanel({ error, componentStack, scope, onHome }: FallbackProps & { scope: 'page' | 'app'; onHome?: () => void }) {
  const chunk = isChunkLoadError(error);
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const descId = useId();
  const title = chunk ? 'This page needs a reload' : scope === 'page' ? 'This page hit an error' : 'Options Desk hit an error';
  const lead = chunk
    ? 'The app was updated, or the connection dropped, while this tab was open, so part of it could not be downloaded. Reloading fetches the current version; your books and settings are kept.'
    : scope === 'page'
      ? 'The rest of the app still works: pick another page on the left, or reload this one. Your books and settings are saved in this browser and are kept when you reload.'
      : 'The app could not start. Reloading usually fixes it; your books and settings are saved in this browser and are kept when you reload.';
  const stack = [error.stack, componentStack && `Component stack:${componentStack}`].filter(Boolean).join('\n\n');

  return (
    <div className={cx('flex w-full justify-center overflow-y-auto p-4 sm:p-8', scope === 'app' ? 'min-h-dvh items-center bg-bg text-fg' : 'h-full items-start')}>
      <section role="alert" aria-labelledby={`${descId}-t`} className="w-full max-w-[560px] rounded-md border border-line bg-panel">
        <header className="flex items-center gap-2 border-b border-line px-4 py-2.5">
          <span className="size-2 shrink-0 rounded-full bg-warn" aria-hidden="true" />
          <h2 id={`${descId}-t`} className="text-[14px] font-semibold">
            {title}
          </h2>
        </header>
        <div className="flex flex-col gap-3 px-4 py-3 text-[13px]">
          <p className="leading-relaxed text-muted">{lead}</p>
          <div>
            <div className="mb-1 text-[11px] font-semibold tracking-wide text-faint uppercase">What happened</div>
            <p className="num rounded-[5px] border border-line bg-bg px-2.5 py-1.5 text-[12px] break-words text-fg">{error.message || error.name}</p>
            {import.meta.env.DEV && stack && (
              <details className="mt-1.5 text-[12px] text-muted">
                <summary className="cursor-pointer select-none hover:text-fg">Stack trace (development only)</summary>
                <pre className="num mt-1 max-h-[240px] overflow-auto rounded-[5px] border border-line bg-bg p-2 text-[11px] leading-snug whitespace-pre-wrap">{stack}</pre>
              </details>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Button variant="primary" onClick={() => window.location.reload()}>
              Reload page
            </Button>
            {onHome ? (
              <Button onClick={onHome}>Go to Markets</Button>
            ) : (
              <a href="/" className="inline-flex h-7 items-center rounded-[5px] border border-line bg-raised px-2.5 text-[13px] font-medium text-fg hover:border-line-strong">
                Go to Markets
              </a>
            )}
          </div>
        </div>
        {!chunk && (
          <div className="flex flex-col gap-2 border-t border-line px-4 py-3 text-[13px]">
            <p className="leading-relaxed text-muted">
              <span className="font-medium text-fg">Still broken after a reload?</span> A damaged saved workspace can crash every load. Download a backup of it, then reset this
              browser to a fresh workspace.
            </p>
            {done ? (
              <p role="status" className="text-fg">
                {done}
              </p>
            ) : confirming ? (
              <div className="flex flex-col gap-2 rounded-[5px] border border-neg/40 bg-neg/[0.06] px-3 py-2">
                <p id={`${descId}-c`} className="leading-relaxed">
                  This downloads your books, watchlist and preferences as a file, then removes them from this browser and reloads with a fresh workspace. Continue?
                </p>
                <div className="flex flex-wrap gap-1.5">
                  <Button variant="danger" aria-describedby={`${descId}-c`} onClick={() => setDone(backupAndReset())}>
                    Download backup and reset
                  </Button>
                  <Button variant="ghost" onClick={() => setConfirming(false)}>
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <div>
                <Button variant="danger" onClick={() => setConfirming(true)}>
                  Download backup and reset workspace
                </Button>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
