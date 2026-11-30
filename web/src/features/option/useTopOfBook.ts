import { useEffect, useState } from 'react';

const TICKER = 'https://www.deribit.com/api/v2/public/ticker';
const POLL_MS = 5000;

export interface TopOfBook {
  /** Contracts at the best bid and ask (1 contract = 1 BTC or 1 ETH); null when that side is empty. */
  bidSize: number | null;
  askSize: number | null;
  /** When this browser received it, Unix ms (local clock, so its age is never skewed by the server's). */
  at: number;
}

export interface TopOfBookState {
  top: TopOfBook | null;
  /** The last request failed (Deribit unreachable or refused); `top` keeps the last good answer. */
  failed: boolean;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const size = (v: unknown): number | null => {
  const n = num(v);
  return n !== null && n > 0 ? n : null;
};

/**
 * Size at the best bid and ask, read from Deribit's public ticker while the contract page is open. The site's own feed
 * comes from Deribit's book summary, which carries prices but not sizes, so this one page asks Deribit directly: one
 * small public request every 5 s while the tab is visible, with no cookies and no referrer.
 */
export function useTopOfBook(instrument: string): TopOfBookState {
  const [state, setState] = useState<TopOfBookState & { name: string }>({ name: instrument, top: null, failed: false });

  useEffect(() => {
    let stopped = false;
    let timer = 0;
    let ctl: AbortController | null = null;
    const schedule = () => {
      if (!stopped) timer = window.setTimeout(tick, POLL_MS);
    };
    const tick = async () => {
      if (document.visibilityState === 'hidden') return schedule();
      ctl = new AbortController();
      try {
        const res = await fetch(`${TICKER}?instrument_name=${encodeURIComponent(instrument)}`, {
          signal: ctl.signal,
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          cache: 'no-store',
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const r = (await res.json())?.result;
        if (!r) throw new Error('no result');
        if (!stopped) setState({ name: instrument, failed: false, top: { bidSize: size(r.best_bid_amount), askSize: size(r.best_ask_amount), at: Date.now() } });
      } catch (e) {
        if (stopped || (e instanceof DOMException && e.name === 'AbortError')) return;
        setState((s) => ({ ...s, name: instrument, failed: true }));
      }
      schedule();
    };
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      ctl?.abort();
    };
  }, [instrument]);

  // A new contract starts empty rather than showing the previous one's sizes.
  return state.name === instrument ? { top: state.top, failed: state.failed } : { top: null, failed: false };
}
