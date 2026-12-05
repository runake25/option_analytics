/* The live feed's local copy and its hand-off to React, kept free of React and the socket so the batching can be
 * checked in isolation (see liveStore.check.ts).
 *
 * Every message is merged into the map the moment it arrives, so nothing is ever late or lost. Publishing to React
 * is the expensive part (a new options array and a re-render of every consumer), so it happens at most once per
 * animation frame: all messages of a frame share one commit. A hidden tab never gets frames, so it keeps merging
 * into the map and the first frame after it becomes visible publishes once.
 */
import type { OptionData } from '../types';

export type ConnectionStatus = 'connecting' | 'live' | 'polling' | 'offline';

export interface IndexPrices {
  BTC: number;
  ETH: number;
}

/** A diff from the backend publisher: sent as soon as the store changes, at least 25 ms apart. */
export interface BatchMessage {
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
export interface SnapshotMessage {
  type: 'snapshot';
  ts: number;
  /** Seq/epoch of the last batch this snapshot already includes. */
  seq?: number;
  epoch?: number;
  options: OptionData[];
  index?: Record<string, number>;
}

export type ServerMessage = BatchMessage | SnapshotMessage;

export interface LiveData {
  options: OptionData[];
  /** Options whose bid/ask moved since the previous commit: +1 up, −1 down (the last move wins within a frame). */
  changes: Map<string, number>;
  indexPrices: IndexPrices;
  status: ConnectionStatus;
  /** Client time (ms) when any option's bid or ask last changed: the freshness of the quotes. */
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

const emptyChanges = new Map<string, number>();

export const INITIAL_LIVE: LiveData = {
  options: [],
  changes: emptyChanges,
  indexPrices: { BTC: 0, ETH: 0 },
  status: 'connecting',
  lastBookAt: null,
  updatedAt: null,
  version: 0,
  gaps: 0,
  resyncs: 0,
};

export interface LiveStore {
  /** Merge a message into the map now; publish at the next frame. */
  apply(msg: ServerMessage, status?: ConnectionStatus): void;
  setStatus(status: ConnectionStatus): void;
  /** The status the next commit will carry. */
  status(): ConnectionStatus;
  /** Count a gap or a resync request; both are exact, only their publication waits for the frame. */
  count(field: 'gaps' | 'resyncs'): void;
  /** The merged options right now, including everything not yet published. */
  size(): number;
  /** Cancel a scheduled frame. */
  dispose(): void;
}

interface FrameApi {
  request(cb: () => void): number;
  cancel(id: number): void;
}

const browserFrames: FrameApi = {
  request: (cb) => window.requestAnimationFrame(cb),
  cancel: (id) => window.cancelAnimationFrame(id),
};

/**
 * `publish` receives the new state at most once per frame. `frames` is injectable for tests.
 */
export function createLiveStore(publish: (next: LiveData) => void, frames: FrameApi = browserFrames, now: () => number = Date.now): LiveStore {
  const map = new Map<string, OptionData>();
  let published: LiveData = INITIAL_LIVE;
  // What the next commit will carry; everything below is written by apply() immediately.
  let index: IndexPrices = INITIAL_LIVE.indexPrices;
  let bookAt: number | null = null;
  let status: ConnectionStatus = INITIAL_LIVE.status;
  let updatedAt: number | null = null;
  let version = 0;
  let gaps = 0;
  let resyncs = 0;
  let changes = new Map<string, number>();
  let optionsDirty = false;
  let dirty = false;
  let frame: number | undefined;

  const flush = () => {
    frame = undefined;
    if (!dirty) return;
    published = {
      options: optionsDirty ? Array.from(map.values()) : published.options,
      changes: changes.size > 0 ? changes : emptyChanges,
      indexPrices: index,
      lastBookAt: bookAt,
      status,
      updatedAt,
      version,
      gaps,
      resyncs,
    };
    changes = new Map();
    optionsDirty = false;
    dirty = false;
    publish(published);
  };

  const schedule = () => {
    dirty = true;
    if (frame === undefined) frame = frames.request(flush);
  };

  return {
    apply(msg, nextStatus) {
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
      if (bookMoved || (bookAt === null && (msg.options?.length ?? 0) > 0)) bookAt = now();
      if (msg.type === 'batch') {
        for (const name of msg.removed ?? []) map.delete(name);
      }
      if (msg.index) {
        index = { BTC: msg.index.BTC ?? index.BTC, ETH: msg.index.ETH ?? index.ETH };
      }
      if (msg.type === 'snapshot' || (msg.options?.length ?? 0) > 0 || (msg.type === 'batch' && (msg.removed?.length ?? 0) > 0)) {
        optionsDirty = true;
      }
      if (nextStatus) status = nextStatus;
      updatedAt = msg.ts;
      version += 1;
      schedule();
    },
    setStatus(next) {
      if (status === next) return;
      status = next;
      schedule();
    },
    count(field) {
      if (field === 'gaps') gaps += 1;
      else resyncs += 1;
      schedule();
    },
    status: () => status,
    size: () => map.size,
    dispose() {
      if (frame !== undefined) frames.cancel(frame);
      frame = undefined;
    },
  };
}
