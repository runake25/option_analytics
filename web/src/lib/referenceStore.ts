/**
 * One shared cache of per-expiry model references (lib/reference.ts) for pages that do not build SVI slices
 * themselves (Markets, the contract page). Slices are built lazily, only for the short-dated expiries someone asks
 * about, and each is refitted at most every REFIT_MS. Refits are spread out (at most one per REFIT_GAP_MS while a
 * cached value exists), so a page asking for several expiries never pays for all the fits in one frame. Every caller
 * gets the same ExpiryRef object until it is refreshed, so memoised rows do not re-render for it.
 */
import type { OptionData } from '../types';
import { expiryTime } from './options';
import type { ModelData } from './modelTypes';
import { DEFAULT_MIN_DAYS, REF_MIN_DAYS, expiryRef, sviRefIv, type ExpiryRef } from './reference';
import { buildSlice, type QuoteIn } from '../vol/smile';

const REFIT_MS = 5000;
const REFIT_GAP_MS = 250;
/** Bates entries only need re-deciding when the day count crosses min_days (or the model refits). */
const BATES_TTL_MS = 60_000;

interface Entry {
  at: number;
  model: ModelData | null;
  ref: ExpiryRef;
}

const cache = new Map<string, Entry>();
const groups = new WeakMap<OptionData[], Map<string, QuoteIn[]>>();
let lastRefit = 0;

function quotesOf(options: OptionData[], u: string, expiry: string): QuoteIn[] {
  let g = groups.get(options);
  if (!g) {
    g = new Map();
    for (const o of options) {
      const id = `${o.underlying}:${o.expiration}`;
      const a = g.get(id);
      if (a) a.push(o);
      else g.set(id, [o]);
    }
    groups.set(options, g);
  }
  return g.get(`${u}:${expiry}`) ?? [];
}

/**
 * The reference of one expiry. Cached; see the module comment.
 */
export function getExpiryRef(options: OptionData[], u: string, expiry: string, model: ModelData | null): ExpiryRef {
  const id = `${u}:${expiry}`;
  const now = Date.now();
  const hit = cache.get(id);
  if (hit && hit.model === model) {
    const ttl = hit.ref.source === 'svi' || hit.ref.state === 'no-svi' ? REFIT_MS : BATES_TTL_MS;
    const age = now - hit.at;
    // Fresh, or stale but another refit just ran: serve the cached value and let a later render refresh it.
    if (age < ttl || (hit.ref.svi && now - lastRefit < REFIT_GAP_MS && age < 4 * ttl)) return hit.ref;
  }
  const t = expiryTime(expiry);
  const days = Number.isFinite(t) ? (t - now) / 86_400_000 : NaN;
  const minDays = model?.min_days ?? DEFAULT_MIN_DAYS;
  const short = days < minDays && days >= REF_MIN_DAYS;
  const slice = short ? buildSlice(expiry, quotesOf(options, u, expiry)) : null;
  if (short) lastRefit = now;
  let ref = expiryRef({ expiry, days, minDays, slice });
  // Keep the previous object while the refit moves the curve and the threshold by less than the display shows, so the
  // chain's memoised rows do not all re-render every refit for nothing.
  if (hit && hit.model === model && sameRef(hit.ref, ref)) ref = hit.ref;
  cache.set(id, { at: now, model, ref });
  if (cache.size > 200) {
    for (const [k, e] of cache) if (now - e.at > BATES_TTL_MS) cache.delete(k);
  }
  return ref;
}

/** Vol points below which a refit is not worth a re-render. */
const SAME_VP = 0.05;

/** Same state, and the SVI curve within SAME_VP everywhere it is read (sampled across the band). */
function sameRef(a: ExpiryRef, b: ExpiryRef): boolean {
  if (a.state !== b.state || a.source !== b.source) return false;
  if (!a.svi || !b.svi) return a.svi === b.svi;
  if (Math.abs(a.svi.bandLo - b.svi.bandLo) > 1e-3 || Math.abs(a.svi.bandHi - b.svi.bandHi) > 1e-3) return false;
  if (a.svi.kLo !== b.svi.kLo || a.svi.kHi !== b.svi.kHi || a.svi.n !== b.svi.n) return false;
  for (let i = 0; i <= 12; i++) {
    const K = b.svi.forward * Math.exp(b.svi.bandLo + ((b.svi.bandHi - b.svi.bandLo) * i) / 12);
    const x = sviRefIv(a.svi, K);
    const y = sviRefIv(b.svi, K);
    if (x === null || y === null || Math.abs(x - y) >= SAME_VP) return false;
  }
  return true;
}
