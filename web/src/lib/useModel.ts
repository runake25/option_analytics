import { useSyncExternalStore } from 'react';
import { API_URL } from './api';
import type { ModelData, ModelUnderlying } from './modelTypes';

const REFRESH_MS = 15_000;

export type { ModelData, ModelInstrument, ModelUnderlying } from './modelTypes';
export { FIT_NOISE_FLOOR_VOL_PTS, fitNoiseVolPts } from './modelTypes';

export interface ModelState {
  data: ModelData | null;
  error: string | null;
  fittedAt: Date | null;
}

const EMPTY: ModelState = { data: null, error: null, fittedAt: null };

interface Entry {
  state: ModelState;
  subs: Set<() => void>;
  timer: number | undefined;
  ctl: AbortController | null;
  lastFetch: number;
}

const entries = new Map<string, Entry>();

function entry(u: string): Entry {
  let e = entries.get(u);
  if (!e) {
    e = { state: EMPTY, subs: new Set(), timer: undefined, ctl: null, lastFetch: 0 };
    entries.set(u, e);
  }
  return e;
}

function set(e: Entry, state: ModelState) {
  e.state = state;
  e.subs.forEach((f) => f());
}

async function load(u: string) {
  const e = entry(u);
  if (e.ctl) return; // already in flight
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  const ctl = new AbortController();
  e.ctl = ctl;
  e.lastFetch = Date.now();
  try {
    const res = await fetch(`${API_URL}/api/model/${u}`, { signal: ctl.signal });
    if (!res.ok) {
      // 503 before the first fit: keep any earlier good data.
      set(e, { ...e.state, error: `HTTP ${res.status}` });
      return;
    }
    const body = (await res.json()) as Partial<ModelData>;
    const fitted = body.fitted_at ? new Date(body.fitted_at) : null;
    set(e, {
      data: { ...body, underlying: body.underlying ?? u, fitted_at: body.fitted_at ?? '', instruments: body.instruments ?? {} },
      error: null,
      fittedAt: fitted && !Number.isNaN(fitted.getTime()) ? fitted : null,
    });
  } catch (err) {
    if ((err as { name?: string })?.name !== 'AbortError') set(e, { ...e.state, error: 'offline' });
  } finally {
    if (e.ctl === ctl) e.ctl = null;
  }
}

function onVisible() {
  if (document.visibilityState !== 'visible') return;
  entries.forEach((e, u) => {
    if (e.subs.size && Date.now() - e.lastFetch >= REFRESH_MS) void load(u);
  });
}

let visListener = false;

function subscribe(u: string, cb: () => void) {
  const e = entry(u);
  e.subs.add(cb);
  if (e.subs.size === 1) {
    if (Date.now() - e.lastFetch >= REFRESH_MS / 2) void load(u);
    if (e.timer === undefined) e.timer = window.setInterval(() => void load(u), REFRESH_MS);
    if (!visListener) {
      visListener = true;
      document.addEventListener('visibilitychange', onVisible);
    }
  }
  return () => {
    e.subs.delete(cb);
    // Defer teardown: React re-subscribes synchronously on re-render and in StrictMode,
    // and tearing down here would abort the in-flight request every time.
    window.setTimeout(() => {
      if (e.subs.size !== 0) return;
      window.clearInterval(e.timer);
      e.timer = undefined;
      if (e.ctl) {
        e.ctl.abort();
        e.ctl = null;
        e.lastFetch = 0; // the aborted request never landed; fetch again on next subscribe
      }
    }, 1000);
  };
}

const subscribers = new Map<string, (cb: () => void) => () => void>();
/** One stable subscribe function per underlying, so React doesn't resubscribe every render. */
function subscriberFor(u: string) {
  let s = subscribers.get(u);
  if (!s) {
    s = (cb: () => void) => subscribe(u, cb);
    subscribers.set(u, s);
  }
  return s;
}
const noopSubscribe = () => () => undefined;

/**
 * Calibrated (Bates) model output for one underlying. One module-level cache and one 15 s poll per
 * underlying, shared by every consumer. Errors and 503 (no fit yet) leave `data` null or at the last
 * good value; this hook never throws. Pass null to skip.
 */
export function useModel(underlying: ModelUnderlying | string | null): ModelState {
  const key = underlying ?? '';
  return useSyncExternalStore(
    key ? subscriberFor(key) : noopSubscribe,
    () => (key ? entry(key).state : EMPTY),
    () => EMPTY,
  );
}
