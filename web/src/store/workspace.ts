import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { OptionData } from '../types';
import { MIN_QTY, type Underlying, type Unit } from '../lib/options';
import { combineLegs, entryPriceFor, isLinearInstrument, legLabel, normalizeLegQty, normalizeQty, sanitizeLegs, stampEntries, type Leg, type PriceMode, type Side } from '../position/model';

/**
 * The user's workspace ("profile"): books of simulated positions, a watchlist and display
 * preferences. Everything lives in this browser (localStorage) and can be exported as JSON.
 * Nothing here ever sends an order.
 */

export type ChainColumn = 'oi' | 'vol' | 'delta' | 'gamma' | 'vega' | 'theta' | 'mark' | 'iv';
export const ALL_COLUMNS: ChainColumn[] = ['oi', 'vol', 'delta', 'gamma', 'vega', 'theta', 'mark', 'iv'];
export const DEFAULT_COLUMNS: ChainColumn[] = ['oi', 'delta', 'iv'];

/** Bid/ask cells show premiums or implied vols. */
export type QuoteMode = 'price' | 'iv';
export type Theme = 'dark' | 'light';
export type StrikeWindow = 'near' | 'all';

export interface Prefs {
  underlying: Underlying;
  unit: Unit;
  priceMode: PriceMode;
  quoteMode: QuoteMode;
  columns: ChainColumn[];
  strikeWindow: StrikeWindow;
  theme: Theme;
  introDismissed: boolean;
  /**
   * Size of each simulated trade from the Markets page: the ticket buttons, clicks on the chain's bid and ask,
   * the b / s keys and the −/+ steppers. In units of the underlying; snapped per underlying with normalizeQty.
   */
  clickSize: number;
}

/** A named set of simulated legs: one strategy or one book of trades. */
export interface Book {
  id: string;
  name: string;
  legs: Leg[];
  note?: string;
  createdAt: number;
  updatedAt: number;
}

export interface Toast {
  id: number;
  text: string;
  /** Show an Undo button. */
  undo: boolean;
}

interface Persisted {
  prefs: Prefs;
  books: Book[];
  activeBookId: string;
  watchlist: string[];
}

interface Transient {
  /** Instrument focused in the chain / ticket panel. */
  selected: string | null;
  toast: Toast | null;
  undoStack: Array<{ bookId: string; legs: Leg[] }>;
}

interface Actions {
  setPref: <K extends keyof Prefs>(key: K, value: Prefs[K]) => void;
  select: (instrument: string | null) => void;
  dismissToast: () => void;

  /** Adds `qty` contracts (default 1, or one step while the leg is under 1) to the active book. */
  addLeg: (o: OptionData, side: Side, qty?: number) => void;
  /** Sets a leg's size, snapped to Deribit's minimum and step. Returns the size applied. */
  setQty: (instrument: string, qty: number, o?: OptionData) => number;
  flipLeg: (instrument: string) => void;
  removeLeg: (instrument: string) => void;
  /**
   * Takes one unit off an existing long (side 1) or short (side -1): the inverse of addLeg's default size
   * (1, or one step while the leg is under 1), or `qty` when given. At zero the leg is removed. With no such
   * position it changes nothing, shows a notice and returns false.
   */
  reduceLeg: (instrument: string, side: Side, qty?: number) => boolean;
  replaceLegs: (legs: Leg[], message?: string) => void;
  clearLegs: () => void;
  /** Resets every leg's entry price to the current quote (the underlying leg to `index` when given). */
  repriceEntries: (byName: Map<string, OptionData>, index?: Partial<Record<string, number>>) => void;
  undo: () => void;

  createBook: (name?: string, legs?: Leg[]) => string;
  renameBook: (id: string, name: string) => void;
  setBookNote: (id: string, note: string) => void;
  duplicateBook: (id: string) => string | null;
  deleteBook: (id: string) => void;
  setActiveBook: (id: string) => void;

  toggleWatch: (instrument: string) => void;

  exportWorkspace: () => string;
  importWorkspace: (json: string) => { ok: true } | { ok: false; error: string };
}

export type WorkspaceState = Persisted & Transient & Actions;

const STORAGE_KEY = 'od.workspace.v1';
const LEGACY_POSITION_KEY = 'od.position.v1';
const UNDO_LIMIT = 20;
/** Most books a workspace holds; createBook / duplicateBook refuse beyond it. */
export const MAX_BOOKS = 50;

const DEFAULT_PREFS: Prefs = {
  underlying: 'BTC',
  unit: 'usd',
  priceMode: 'market',
  quoteMode: 'price',
  columns: DEFAULT_COLUMNS,
  strikeWindow: 'near',
  theme: 'dark',
  introDismissed: false,
  clickSize: 1,
};

const newId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

function makeBook(name: string, legs: Leg[] = []): Book {
  const now = Date.now();
  return { id: newId(), name, legs, createdAt: now, updatedAt: now };
}

/** The strategy builder used to keep one position under od.position.v1; carry it over once. */
function legacyLegs(): Leg[] {
  try {
    const raw = localStorage.getItem(LEGACY_POSITION_KEY);
    if (!raw) return [];
    const v = JSON.parse(raw);
    return sanitizeLegs(v?.legs);
  } catch {
    return [];
  }
}

function initialPersisted(): Persisted {
  const legacy = legacyLegs();
  const book = makeBook('Scratch', legacy);
  return { prefs: DEFAULT_PREFS, books: [book], activeBookId: book.id, watchlist: [] };
}

const round6 = (q: number) => Math.round(q * 1e6) / 1e6;
export const underlyingOf = (instrument: string) => instrument.split('-')[0];

// Implemented in position/model (shared with the sanitisers); re-exported for the UI.
export { normalizeQty };

/** Validates stored prefs; anything missing or invalid falls back to `base` (defaults, or the current prefs on import). */
function sanitizePrefs(raw: unknown, base: Prefs = DEFAULT_PREFS): Prefs {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof Prefs, unknown>>;
  let columns = base.columns;
  if (Array.isArray(p.columns)) {
    const cols = Array.from(new Set(p.columns.filter((c): c is ChainColumn => ALL_COLUMNS.includes(c as ChainColumn))));
    if (cols.length || p.columns.length === 0) columns = cols;
  }
  return {
    underlying: p.underlying === 'ETH' || p.underlying === 'BTC' ? p.underlying : base.underlying,
    unit: p.unit === 'coin' || p.unit === 'usd' ? p.unit : base.unit,
    priceMode: p.priceMode === 'mark' || p.priceMode === 'market' ? p.priceMode : base.priceMode,
    quoteMode: p.quoteMode === 'iv' || p.quoteMode === 'price' ? p.quoteMode : base.quoteMode,
    columns,
    strikeWindow: p.strikeWindow === 'all' || p.strikeWindow === 'near' ? p.strikeWindow : base.strikeWindow,
    theme: p.theme === 'light' || p.theme === 'dark' ? p.theme : base.theme,
    introDismissed: typeof p.introDismissed === 'boolean' ? p.introDismissed : base.introDismissed,
    clickSize: typeof p.clickSize === 'number' && Number.isFinite(p.clickSize) && p.clickSize > 0 && p.clickSize <= 10_000 ? p.clickSize : base.clickSize,
  };
}

/** Valid books only, at most MAX_BOOKS, with unique ids (a repeated id gets a fresh one). */
function sanitizeBooks(raw: unknown): Book[] {
  if (!Array.isArray(raw)) return [];
  const out: Book[] = [];
  const ids = new Set<string>();
  for (const r of raw) {
    if (out.length >= MAX_BOOKS) break;
    if (!r || typeof r !== 'object') continue;
    const b = r as Record<string, unknown>;
    if (typeof b.id !== 'string' || !b.id || typeof b.name !== 'string') continue;
    const id = ids.has(b.id) ? newId() : b.id;
    ids.add(id);
    out.push({
      id,
      name: b.name.slice(0, 80),
      legs: sanitizeLegs(b.legs),
      note: typeof b.note === 'string' ? b.note.slice(0, 2000) : undefined,
      createdAt: typeof b.createdAt === 'number' && Number.isFinite(b.createdAt) ? b.createdAt : Date.now(),
      updatedAt: typeof b.updatedAt === 'number' && Number.isFinite(b.updatedAt) ? b.updatedAt : Date.now(),
    });
  }
  return out;
}

function sanitizeWatchlist(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  return Array.from(new Set(raw.filter((x): x is string => typeof x === 'string'))).slice(0, 200);
}

function sanitizePersisted(raw: unknown): Persisted {
  const v = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  let books = sanitizeBooks(v.books);
  if (!books.length) books = [makeBook('Scratch')];
  const activeBookId = typeof v.activeBookId === 'string' && books.some((b) => b.id === v.activeBookId) ? v.activeBookId : books[0].id;
  return { prefs: sanitizePrefs(v.prefs), books, activeBookId, watchlist: sanitizeWatchlist(v.watchlist) ?? [] };
}

let toastSeq = 0;

export const useWorkspace = create<WorkspaceState>()(
  persist(
    (set, get) => {
      /** Replace the active book's legs, remembering the previous ones for undo. */
      const commit = (legs: Leg[], message?: string) => {
        const { books, activeBookId, undoStack } = get();
        const book = books.find((b) => b.id === activeBookId);
        if (!book) return;
        if (JSON.stringify(book.legs) === JSON.stringify(legs)) return;
        const stack = [...undoStack, { bookId: book.id, legs: book.legs }].slice(-UNDO_LIMIT);
        set({
          books: books.map((b) => (b.id === book.id ? { ...b, legs, updatedAt: Date.now() } : b)),
          undoStack: stack,
          toast: message ? { id: ++toastSeq, text: message, undo: true } : get().toast,
        });
      };
      const activeLegs = () => get().books.find((b) => b.id === get().activeBookId)?.legs ?? [];

      return {
        ...initialPersisted(),
        selected: null,
        toast: null,
        undoStack: [],

        setPref: (key, value) => set((s) => ({ prefs: { ...s.prefs, [key]: value } })),
        select: (instrument) => set({ selected: instrument }),
        dismissToast: () => set({ toast: null }),

        addLeg: (o, side, qty) => {
          const prev = activeLegs();
          const cur = prev.find((l) => l.instrument === o.instrument_name);
          const step = MIN_QTY[o.underlying] ?? 1;
          const addQty = qty !== undefined ? normalizeQty(o.underlying, qty) : cur && cur.qty < 1 ? step : 1;
          const incoming: Leg = {
            instrument: o.instrument_name,
            side,
            qty: addQty,
            entryPrice: entryPriceFor(o, side, get().prefs.priceMode),
            entryAt: Date.now(),
          };
          const merged = combineLegs(cur, incoming);
          let next: Leg[];
          if (!cur) next = [...prev, incoming];
          else if (merged) next = prev.map((l) => (l.instrument === o.instrument_name ? merged : l));
          else next = prev.filter((l) => l.instrument !== o.instrument_name);
          // Worded as a simulation every time: a price click must never read as an order sent to the venue.
          const px = incoming.entryPrice;
          const at = px !== undefined && px > 0 ? ` at $${px.toLocaleString('en-US', { maximumFractionDigits: 2 })}` : '';
          commit(next, `Simulated ${side === 1 ? 'buy' : 'sell'} ${+addQty.toFixed(3)} × ${legLabel(o.instrument_name)}${at} · nothing sent to Deribit`);
        },

        setQty: (instrument, qty, o) => {
          const applied = normalizeLegQty(instrument, qty);
          const next = activeLegs().map((l) => {
            if (l.instrument !== instrument) return l;
            if (applied > l.qty && o && l.entryPrice !== undefined) {
              const grown = combineLegs(l, {
                instrument,
                side: l.side,
                qty: round6(applied - l.qty),
                entryPrice: entryPriceFor(o, l.side, get().prefs.priceMode),
                entryAt: Date.now(),
              });
              return grown ?? l;
            }
            return { ...l, qty: applied };
          });
          commit(next);
          return applied;
        },

        flipLeg: (instrument) => {
          // A flipped leg is a new trade on the other side of the book: drop the old entry so it is
          // valued at the live quote for its new side instead of showing the spread as instant P&L.
          const next = activeLegs().map((l) => {
            if (l.instrument !== instrument) return l;
            return { instrument: l.instrument, side: (l.side * -1) as Side, qty: l.qty };
          });
          commit(next, `Flipped ${legLabel(instrument)}`);
        },

        removeLeg: (instrument) => commit(activeLegs().filter((l) => l.instrument !== instrument), `Removed ${legLabel(instrument)}`),

        reduceLeg: (instrument, side, qty) => {
          const prev = activeLegs();
          const cur = prev.find((l) => l.instrument === instrument && l.side === side);
          const what = side === 1 ? 'long' : 'short';
          if (!cur) {
            set({ toast: { id: ++toastSeq, text: `No ${what} ${legLabel(instrument)} to reduce`, undo: false } });
            return false;
          }
          const step = MIN_QTY[underlyingOf(instrument)] ?? 1;
          const by = qty !== undefined && Number.isFinite(qty) && qty > 0 ? qty : cur.qty < 1 ? step : 1;
          const left = round6(cur.qty - by);
          // entry price and time stay: reducing a position does not change its cost basis
          const next = left > 1e-9 ? prev.map((l) => (l === cur ? { ...l, qty: left } : l)) : prev.filter((l) => l !== cur);
          commit(next, left > 1e-9 ? `Reduced ${what} ${legLabel(instrument)} to ${+left.toFixed(3)}` : `Closed ${what} ${legLabel(instrument)}`);
          return true;
        },

        replaceLegs: (legs, message) => commit(legs, message ?? 'Replaced the legs'),

        clearLegs: () => commit([], 'Cleared the book'),

        repriceEntries: (byName, index) => {
          const now = Date.now();
          const legs = activeLegs();
          if (!byName.size && !Object.keys(index ?? {}).length) {
            set({ toast: { id: ++toastSeq, text: 'No quotes loaded yet; entries unchanged', undo: false } });
            return;
          }
          const bare = legs.map((l): Leg => {
            const px = isLinearInstrument(l.instrument) ? index?.[underlyingOf(l.instrument)] : undefined;
            return px && px > 0 ? { instrument: l.instrument, side: l.side, qty: l.qty, entryPrice: px, entryAt: now } : { instrument: l.instrument, side: l.side, qty: l.qty };
          });
          // A leg with no quote to re-price against keeps the entry it already had.
          const stamped = stampEntries(bare, byName, get().prefs.priceMode, now).map((l, i) => (l.entryPrice === undefined ? legs[i] : l));
          commit(stamped, 'Entry prices reset to current quotes');
        },

        undo: () => {
          const { undoStack, books } = get();
          const last = undoStack[undoStack.length - 1];
          if (!last) return;
          set({
            undoStack: undoStack.slice(0, -1),
            books: books.map((b) => (b.id === last.bookId ? { ...b, legs: last.legs, updatedAt: Date.now() } : b)),
            activeBookId: books.some((b) => b.id === last.bookId) ? last.bookId : get().activeBookId,
            toast: { id: ++toastSeq, text: 'Undone', undo: false },
          });
        },

        createBook: (name, legs = []) => {
          const { books } = get();
          if (books.length >= MAX_BOOKS) {
            // Callers get the active book's id back (return type unchanged) and can check `MAX_BOOKS` first.
            set({ toast: { id: ++toastSeq, text: `Book limit reached (${MAX_BOOKS}). Delete a book first.`, undo: false } });
            return get().activeBookId;
          }
          const book = makeBook(name?.trim() || `Book ${books.length + 1}`, legs);
          set({ books: [...books, book], activeBookId: book.id, toast: { id: ++toastSeq, text: `Created ${book.name}`, undo: false } });
          return book.id;
        },
        renameBook: (id, name) =>
          set((s) => ({ books: s.books.map((b) => (b.id === id ? { ...b, name: name.trim().slice(0, 80) || b.name, updatedAt: Date.now() } : b)) })),
        setBookNote: (id, note) => set((s) => ({ books: s.books.map((b) => (b.id === id ? { ...b, note: note.slice(0, 2000), updatedAt: Date.now() } : b)) })),
        duplicateBook: (id) => {
          const src = get().books.find((b) => b.id === id);
          if (!src) return null;
          if (get().books.length >= MAX_BOOKS) {
            set({ toast: { id: ++toastSeq, text: `Book limit reached (${MAX_BOOKS}). Delete a book first.`, undo: false } });
            return null;
          }
          return get().createBook(`${src.name} copy`, src.legs.map((l) => ({ ...l })));
        },
        deleteBook: (id) => {
          const { books, activeBookId } = get();
          const left = books.filter((b) => b.id !== id);
          const deleted = books.find((b) => b.id === id);
          const nextBooks = left.length ? left : [makeBook('Scratch')];
          set({
            books: nextBooks,
            activeBookId: activeBookId === id ? nextBooks[0].id : activeBookId,
            undoStack: get().undoStack.filter((u) => u.bookId !== id),
            toast: deleted ? { id: ++toastSeq, text: `Deleted ${deleted.name}`, undo: false } : null,
          });
        },
        setActiveBook: (id) => {
          if (get().books.some((b) => b.id === id)) set({ activeBookId: id });
        },

        toggleWatch: (instrument) =>
          set((s) => {
            const on = s.watchlist.includes(instrument);
            return {
              watchlist: on ? s.watchlist.filter((x) => x !== instrument) : [...s.watchlist, instrument].slice(-200),
              toast: { id: ++toastSeq, text: `${on ? 'Removed from' : 'Added to'} watchlist: ${legLabel(instrument)}`, undo: false },
            };
          }),

        exportWorkspace: () => {
          const { prefs, books, activeBookId, watchlist } = get();
          return JSON.stringify({ app: 'options-desk', version: 1, exportedAt: new Date().toISOString(), prefs, books, activeBookId, watchlist }, null, 2);
        },
        importWorkspace: (json) => {
          let raw: unknown;
          try {
            raw = JSON.parse(json);
          } catch {
            return { ok: false, error: 'That file is not valid JSON.' };
          }
          const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
          const books = sanitizeBooks(r.books);
          if (!books.length) {
            return { ok: false, error: 'No usable books found. Export a workspace from Options Desk and import that file.' };
          }
          const cur = get();
          const activeBookId = typeof r.activeBookId === 'string' && books.some((b) => b.id === r.activeBookId) ? r.activeBookId : books[0].id;
          // Parts missing from the file keep their current values rather than resetting.
          const prefs = r.prefs && typeof r.prefs === 'object' ? sanitizePrefs(r.prefs, cur.prefs) : cur.prefs;
          const watchlist = sanitizeWatchlist(r.watchlist) ?? cur.watchlist;
          set({ prefs, books, activeBookId, watchlist, undoStack: [], toast: { id: ++toastSeq, text: `Imported ${books.length} ${books.length === 1 ? 'book' : 'books'}`, undo: false } });
          return { ok: true };
        },
      };
    },
    {
      name: STORAGE_KEY,
      version: 1,
      // Any stored version is read by merge() through sanitizePersisted, so a rollback or a later schema keeps the user's books.
      migrate: (persisted) => persisted as Persisted,
      storage: createJSONStorage(() => localStorage),
      partialize: (s): Persisted => ({ prefs: s.prefs, books: s.books, activeBookId: s.activeBookId, watchlist: s.watchlist }),
      merge: (persisted, current) => (persisted ? { ...current, ...sanitizePersisted(persisted) } : current),
    },
  ),
);

/**
 * The legacy single-position key is carried over into the first book at startup; once the workspace
 * itself is safely persisted the old key is removed so it can never resurrect stale legs.
 */
function finishLegacyMigration() {
  try {
    if (localStorage.getItem(LEGACY_POSITION_KEY) === null) return;
    if (localStorage.getItem(STORAGE_KEY) === null) useWorkspace.setState({}); // persist writes the migrated state
    if (localStorage.getItem(STORAGE_KEY) !== null) localStorage.removeItem(LEGACY_POSITION_KEY);
  } catch {
    /* storage unavailable: leave it */
  }
}
finishLegacyMigration();

/** The active book (always defined: the store keeps at least one). */
export function useActiveBook(): Book {
  return useWorkspace((s) => s.books.find((b) => b.id === s.activeBookId) ?? s.books[0]);
}

export function usePrefs(): Prefs {
  return useWorkspace((s) => s.prefs);
}
