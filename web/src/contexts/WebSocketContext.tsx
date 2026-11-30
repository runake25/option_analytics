import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { OptionData } from '../types';
import { INITIAL_SEQ_STATE, sequence, type SeqState } from '../lib/sequencer';
import { API_URL, WS_URL } from '../lib/api';

const MIN_RECONNECT_MS = 1_000;
const MAX_RECONNECT_MS = 30_000;
// The server publishes at least one batch per second while the market moves
// (index prices change constantly), so a minute of silence means a dead socket.
const STALE_SOCKET_MS = 60_000;
// While the socket is down, keep the table fresh over plain HTTP.
const POLL_MS = 10_000;
// A connection must stay up this long before the reconnect backoff resets.
const STABLE_SOCKET_MS = 10_000;
// The server rate-limits resync requests per client; match it so we never spam.
const RESYNC_MIN_MS = 2_000;

/** One-per-second diff from the backend publisher. */
interface BatchMessage {
  type: 'batch';
  ts: number;
  /** Per-epoch batch counter; absent on servers that predate sequencing. */
  seq?: number;
  epoch?: number;
  index?: Record<string, number>;
  options?: OptionData[];
  removed?: string[];
}

/** Full state, sent once when a socket connects. */
interface SnapshotMessage {
  type: 'snapshot';
  ts: number;
  /** Seq/epoch of the last batch this snapshot already includes. */
  seq?: number;
  epoch?: number;
  options: OptionData[];
  index?: Record<string, number>;
}

type ServerMessage = BatchMessage | SnapshotMessage;

export type ConnectionStatus = 'connecting' | 'live' | 'polling' | 'offline';

export interface IndexPrices {
  BTC: number;
  ETH: number;
}

interface LiveData {
  options: OptionData[];
  /** Options whose bid/ask moved in the latest update: +1 up, −1 down. */
  changes: Map<string, number>;
  indexPrices: IndexPrices;
  status: ConnectionStatus;
  /**
   * Client time (ms) when any option's bid or ask last changed. Marks and IV tick every second but
   * the order books refresh only every ~10 s, so this is the honest freshness of bid/ask.
   */
  lastBookAt: number | null;
  /** Server time (ms) of the most recent update, for "updated Xs ago". */
  updatedAt: number | null;
  /** Number of updates applied, handy as a cheap dependency. */
  version: number;
  /** Sequence gaps / epoch changes detected on the socket since page load. */
  gaps: number;
  /** Resync requests actually sent to the server since page load. */
  resyncs: number;
}

const WebSocketContext = createContext<LiveData | null>(null);
// eslint-disable-next-line react-refresh/only-export-components -- the hook belongs next to its provider
export function useWebSocketContext(): LiveData {
  const ctx = useContext(WebSocketContext);
  if (!ctx) throw new Error('useWebSocketContext must be used within WebSocketProvider');
  return ctx;
}

const emptyChanges = new Map<string, number>();

export function WebSocketProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<LiveData>({
    options: [],
    changes: emptyChanges,
    indexPrices: { BTC: 0, ETH: 0 },
    status: 'connecting',
    lastBookAt: null,
    updatedAt: null,
    version: 0,
    gaps: 0,
    resyncs: 0,
  });

  const optionsRef = useRef(new Map<string, OptionData>());
  const indexRef = useRef<IndexPrices>({ BTC: 0, ETH: 0 });
  const bookAtRef = useRef<number | null>(null);

  /** Merge an update into the local copy and publish it to React once. */
  const apply = useCallback((msg: ServerMessage, status?: ConnectionStatus) => {
    const map = optionsRef.current;
    const changes = new Map<string, number>();
    let bookMoved = false;
    // A snapshot replaces the whole set, but the old entries are kept until the new ones are
    // merged so book changes (and flashes) are still detected across resyncs and HTTP polls.
    const inSnapshot = msg.type === 'snapshot' ? new Set<string>() : null;
    for (const opt of msg.options ?? []) {
      inSnapshot?.add(opt.instrument_name);
      const prev = map.get(opt.instrument_name);
      // Flash only when the book moved. Marks move on every spot tick, which would
      // make every in-the-money row flash continuously.
      if (prev) {
        const move = opt.bid_price + opt.ask_price - (prev.bid_price + prev.ask_price);
        if (move !== 0) changes.set(opt.instrument_name, Math.sign(move));
        if (prev.bid_price !== opt.bid_price || prev.ask_price !== opt.ask_price) bookMoved = true;
      }
      map.set(opt.instrument_name, opt);
    }
    if (inSnapshot) {
      for (const name of Array.from(map.keys())) if (!inSnapshot.has(name)) map.delete(name);
    }
    // The first data ever received counts as fresh; after that only real book moves do.
    if (bookMoved || (bookAtRef.current === null && (msg.options?.length ?? 0) > 0)) bookAtRef.current = Date.now();
    if (msg.type === 'batch') {
      for (const name of msg.removed ?? []) map.delete(name);
    }
    if (msg.index) {
      indexRef.current = {
        BTC: msg.index.BTC ?? indexRef.current.BTC,
        ETH: msg.index.ETH ?? indexRef.current.ETH,
      };
    }
    const optionsChanged = msg.type === 'snapshot' || (msg.options?.length ?? 0) > 0 || (msg.type === 'batch' && (msg.removed?.length ?? 0) > 0);
    setState((s) => ({
      options: optionsChanged ? Array.from(map.values()) : s.options,
      changes: changes.size > 0 ? changes : emptyChanges,
      indexPrices: indexRef.current,
      lastBookAt: bookAtRef.current,
      status: status ?? s.status,
      updatedAt: msg.ts,
      version: s.version + 1,
      gaps: s.gaps,
      resyncs: s.resyncs,
    }));
  }, []);

  const count = useCallback((field: 'gaps' | 'resyncs') => {
    setState((s) => ({ ...s, [field]: s[field] + 1 }));
  }, []);

  const setStatus = useCallback((status: ConnectionStatus) => {
    setState((s) => (s.status === status ? s : { ...s, status }));
  }, []);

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
      count('resyncs');
    };

    const handle = (msg: ServerMessage, status: ConnectionStatus) => {
      const r = sequence(seqState, msg);
      seqState = r.state;
      if (r.action === 'ignore') return;
      apply(msg, status);
      if (r.gap) count('gaps');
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
          setStatus('offline');
          return;
        }
        handle({ type: 'snapshot', ts: Date.now(), options: opts as OptionData[], index: index && typeof index === 'object' ? (index as Record<string, number>) : undefined }, 'polling');
      } catch {
        if (!stopped && !socketLive()) setStatus('offline');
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
      const delay = Math.min(MIN_RECONNECT_MS * 2 ** attempts, MAX_RECONNECT_MS);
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
      setState((s) => (s.status === 'live' ? { ...s, status: 'connecting' } : s));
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
      // Closing a CONNECTING socket logs a browser warning; let it fail quietly instead.
      if (socket?.readyState === WebSocket.OPEN) socket.close();
      socket = null;
    };
  }, [apply, setStatus, count]);

  return <WebSocketContext.Provider value={state}>{children}</WebSocketContext.Provider>;
}
