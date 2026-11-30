import { INSTRUMENT_RE, MAX_QTY, PERP_RE, isSaneEntryPrice, sanitizeLegs, type Leg } from '../../position/model';

export interface SharedBook {
  name: string;
  legs: Leg[];
}

/** `i` is an option name (BTC-27NOV26-70000-C) or the underlying leg (BTC-PERPETUAL); version 1 links carry either. */
interface SharedLeg {
  i: string;
  s: 1 | -1;
  q: number;
  e?: number;
}

const VERSION = 1;
const MAX_LEGS = 30;
const MAX_NAME_LENGTH = 80;
const MAX_PAYLOAD_LENGTH = 8000;

function toBase64Url(text: string): string {
  let binary = '';
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(payload: string): string {
  const padded = payload.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(payload.length / 4) * 4, '=');
  const binary = atob(padded);
  return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
}

/** Payload plus whether legs beyond the 30-leg limit had to be left out of it. */
export function encodeSharedBookChecked(name: string, legs: Leg[]): { payload: string; truncated: boolean } {
  const shared: SharedLeg[] = legs.slice(0, MAX_LEGS).map((l) => ({ i: l.instrument, s: l.side, q: l.qty, ...(isSaneEntryPrice(l.entryPrice) && { e: l.entryPrice }) }));
  return { payload: toBase64Url(JSON.stringify({ v: VERSION, name, legs: shared })), truncated: legs.length > MAX_LEGS };
}

/** URL-safe payload for a book: its name and legs, with entry prices but without timestamps. */
export function encodeSharedBook(name: string, legs: Leg[]): string {
  return encodeSharedBookChecked(name, legs).payload;
}

/** Largest number of legs a share link carries. */
export const MAX_SHARED_LEGS = MAX_LEGS;

/** Parses a payload from `encodeSharedBook`; null when it is malformed in any way. */
export function decodeSharedBook(payload: string): SharedBook | null {
  if (!payload || payload.length > MAX_PAYLOAD_LENGTH) return null;
  try {
    const raw: unknown = JSON.parse(fromBase64Url(payload));
    if (!raw || typeof raw !== 'object') return null;
    const { v, name, legs } = raw as Record<string, unknown>;
    if (v !== VERSION || typeof name !== 'string' || !Array.isArray(legs) || legs.length === 0 || legs.length > MAX_LEGS) return null;
    const mapped: Array<{ instrument: string; side: unknown; qty: unknown; entryPrice: unknown }> = [];
    const seen = new Set<string>();
    for (const l of legs) {
      const { i, s, q, e } = (l && typeof l === 'object' ? l : {}) as Record<string, unknown>;
      // A link is all-or-nothing: anything odd (duplicate instrument, silly size or price) rejects it.
      if (typeof i !== 'string' || !(INSTRUMENT_RE.test(i) || PERP_RE.test(i)) || seen.has(i)) return null;
      if (s !== 1 && s !== -1) return null;
      if (typeof q !== 'number' || !Number.isFinite(q) || q <= 0 || q > MAX_QTY) return null;
      if (e !== undefined && !isSaneEntryPrice(e)) return null;
      seen.add(i);
      mapped.push({ instrument: i, side: s, qty: q, entryPrice: e });
    }
    const clean = sanitizeLegs(mapped);
    if (clean.length !== legs.length) return null;
    return { name: name.trim().slice(0, MAX_NAME_LENGTH) || 'Shared book', legs: clean };
  } catch {
    return null;
  }
}
