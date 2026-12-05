import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { OptionData } from '../types';
import { INITIAL_LIVE, createLiveStore, type ConnectionStatus, type LiveData, type ServerMessage } from '../lib/liveStore';
import { INITIAL_SEQ_STATE, sequence, type SeqState } from '../lib/sequencer';
import { API_URL, WS_URL } from '../lib/api';

const MIN_RECONNECT_MS = 1_000;
const MAX_RECONNECT_MS = 30_000;
// The server publishes a batch every fraction of a second while the market moves
// (index prices change constantly), so a minute of silence means a dead socket.
const STALE_SOCKET_MS = 60_000;
// While the socket is down, keep the table fresh over plain HTTP.
const POLL_MS = 5_000;
// A connection must stay up this long before the reconnect backoff resets.
const STABLE_SOCKET_MS = 10_000;
// The server rate-limits resync requests per client; match it so we never spam.
const RESYNC_MIN_MS = 2_000;

export type { ConnectionStatus, IndexPrices } from '../lib/liveStore';

const WebSocketContext = createContext<LiveData | null>(null);
// eslint-disable-next-line react-refresh/only-export-components -- the hook belongs next to its provider
export function useWebSocketContext(): LiveData {
  const ctx = useContext(WebSocketContext);
  if (!ctx) throw new Error('useWebSocketContext must be used within WebSocketProvider');
  return ctx;
}

export function WebSocketProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<LiveData>(INITIAL_LIVE);
  // Messages merge into the store the moment they arrive; it commits to React once per animation frame.
  const [store] = useState(() => createLiveStore(setState));

  useEffect(() => {
    let socket: WebSocket | null = null;
    let reconnectTimer: number | undefined;
    let pollTimer: number | undefined;
    let stopped = false;
    let attempts = 0;
    let openedAt = 0;
    let lastMessageAt = Date.now();
    let seqState: SeqState = INITIAL_SEQ_STATE;
    let lastResyncAt = 0;
    let resyncTimer: number | undefined;

    const requestResync = () => {
      if (socket?.readyState !== WebSocket.OPEN) return;
      const wait = lastResyncAt + RESYNC_MIN_MS - Date.now();
      if (wait > 0) {
        // A gap inside the rate-limit window must not be forgotten: the snapshot
        // answering the earlier request may predate it. Send once the window opens.
        if (resyncTimer === undefined) {
          resyncTimer = window.setTimeout(() => {
            resyncTimer = undefined;
            requestResync();
          }, wait + 50);
        }
        return;
      }
      lastResyncAt = Date.now();
      socket.send('{"type":"resync"}');
      store.count('resyncs');
    };

    const handle = (msg: ServerMessage, status: ConnectionStatus) => {
      const r = sequence(seqState, msg);
      seqState = r.state;
      if (r.action === 'ignore') return;
      store.apply(msg, status);
      if (r.gap) store.count('gaps');
      if (r.action === 'apply-and-resync') requestResync();
    };

    const socketLive = () => socket?.readyState === WebSocket.OPEN && seqState.synced;

    const poll = async () => {
      try {
        const get = (path: string) =>
          fetch(`${API_URL}${path}`).then((r) => {
            if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
            return r.json() as Promise<unknown>;
          });
        const [opts, index] = await Promise.all([get('/api/options'), get('/api/index-prices')]);
        if (stopped) return;
        // The socket came back while this request was in flight: its state is newer, and a
        // seq-less snapshot would reset the sequencer and flip the status back to 'polling'.
        if (socketLive()) return;
        if (!Array.isArray(opts) || opts.length === 0) {
          store.setStatus('offline');
          return;
        }
        handle({ type: 'snapshot', ts: Date.now(), options: opts as OptionData[], index: index && typeof index === 'object' ? (index as Record<string, number>) : undefined }, 'polling');
      } catch {
        if (!stopped && !socketLive()) store.setStatus('offline');
      }
    };

    const startPolling = () => {
      if (pollTimer !== undefined) return;
      void poll();
      pollTimer = window.setInterval(poll, POLL_MS);
    };
    const stopPolling = () => {
      window.clearInterval(pollTimer);
      pollTimer = undefined;
    };

    function scheduleReconnect() {
      if (stopped) return;
      window.clearTimeout(reconnectTimer);
      // Jitter spreads the herd: after a server restart every tab would otherwise
      // reconnect in the same few milliseconds and ask for a snapshot at once.
      const ceiling = Math.min(MIN_RECONNECT_MS * 2 ** attempts, MAX_RECONNECT_MS);
      const delay = ceiling * (0.5 + Math.random() * 0.5);
      attempts += 1;
      reconnectTimer = window.setTimeout(connect, delay);
    }

    /** The socket is gone (closed, errored, half-open or never created): poll and reconnect. */
    function handleClosed(ws: WebSocket | null) {
      if (stopped || socket !== ws) return;
      if (ws) {
        // Detach first so a late real onclose cannot run this path a second time.
        ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
        try {
          ws.close();
        } catch {
          /* already closed */
        }
        // Only a connection that stayed up counts as healthy; otherwise keep backing off.
        if (Date.now() - openedAt >= STABLE_SOCKET_MS && openedAt > 0) attempts = 0;
      }
      socket = null;
      openedAt = 0;
      // Do not keep claiming "live" for a feed that has stopped; polling decides what comes next.
      if (store.status() === 'live') store.setStatus('connecting');
      startPolling();
      scheduleReconnect();
    }

    function connect() {
      if (stopped) return;
      let ws: WebSocket;
      try {
        ws = new WebSocket(WS_URL);
      } catch {
        // A bad URL must not end the retry chain.
        socket = null;
        startPolling();
        scheduleReconnect();
        return;
      }
      socket = ws;
      ws.onopen = () => {
        if (stopped || socket !== ws) {
          ws.close();
          return;
        }
        openedAt = Date.now();
        lastMessageAt = Date.now();
        // A new connection starts from a fresh snapshot, so the old position is void.
        seqState = INITIAL_SEQ_STATE;
        stopPolling();
      };
      ws.onmessage = (event) => {
        if (stopped || socket !== ws) return;
        lastMessageAt = Date.now();
        // The hub may coalesce queued messages into one frame, newline-separated.
        for (const line of String(event.data).split('\n')) {
          if (!line) continue;
          try {
            handle(JSON.parse(line) as ServerMessage, 'live');
          } catch {
            /* ignore malformed frames */
          }
        }
      };
      ws.onclose = () => handleClosed(ws);
    }

    // Half-open sockets never fire onclose; recycle them when they go quiet.
    const watchdog = window.setInterval(() => {
      if (socket?.readyState === WebSocket.OPEN && Date.now() - lastMessageAt > STALE_SOCKET_MS) {
        handleClosed(socket);
      }
    }, STALE_SOCKET_MS / 4);

    // Reconnect promptly when a backgrounded tab becomes visible again.
    const onVisible = () => {
      if (document.visibilityState === 'visible' && !socket) {
        window.clearTimeout(reconnectTimer);
        attempts = 0;
        connect();
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    connect();
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', onVisible);
      window.clearInterval(watchdog);
      window.clearTimeout(reconnectTimer);
      window.clearTimeout(resyncTimer);
      stopPolling();
      store.dispose();
      // Closing a CONNECTING socket logs a browser warning; let it fail quietly instead.
      if (socket?.readyState === WebSocket.OPEN) socket.close();
      socket = null;
    };
  }, [store]);

  return <WebSocketContext.Provider value={state}>{children}</WebSocketContext.Provider>;
}
