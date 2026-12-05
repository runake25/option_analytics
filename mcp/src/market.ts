import { z } from 'zod';
import type { ModelData } from '../../web/src/lib/modelTypes';
import { buildChain, expiryTime, frontExpiry, summarizeExpiries, type ChainRow, type ExpirySummary, type Underlying } from '../../web/src/lib/options';
import { PARAM_ORDER } from '../../web/src/features/vol/logic';
import { INSTRUMENT_RE } from '../../web/src/position/model';
import type { OptionData } from '../../web/src/types';
import { SliceCache, type Slice } from '../../web/src/vol/smile';
import { fail, toExpiryCode, type Failure } from './contract';

export const YEAR_MS = 365 * 86_400_000;
const RETRY_MS = 5_000;

export interface ExpiryMarket {
  readonly summary: ExpirySummary;
  readonly rows: ChainRow[];
  slice(): Slice | null;
}

export interface UnderlyingMarket {
  readonly underlying: Underlying;
  readonly index: number;
  readonly options: OptionData[];
  readonly byName: ReadonlyMap<string, OptionData>;
  readonly expiries: readonly ExpiryMarket[];
  readonly byExpiry: ReadonlyMap<string, ExpiryMarket>;
  readonly reference: ExpiryMarket | null;
  readonly bates: ModelData | null;
  slices(): Slice[];
}

export interface Snapshot {
  readonly fetchedAt: number;
  readonly asOf: number;
  readonly dropped: number;
  readonly markets: Readonly<Record<Underlying, UnderlyingMarket>>;
}

export interface Market {
  snapshot(): Promise<Snapshot>;
}

export interface MarketOptions {
  ttlMs?: number;
  modelTtlMs?: number;
  staleLimitMs?: number;
  timeoutMs?: number;
  fetch?: typeof fetch;
  now?: () => number;
}

export function createMarket(api: URL, opts: MarketOptions = {}): Market {
  const { ttlMs = 1_500, modelTtlMs = 60_000, staleLimitMs = 5 * 60_000, timeoutMs = 5_000, fetch: get = fetch, now = Date.now } = opts;
  const sliceCache = new SliceCache();
  const models = new Map<Underlying, { at: number; fit: ModelData | null }>();
  let current: Snapshot | null = null;
  let inflight: Promise<Snapshot> | null = null;
  let backoff: { until: number; error: unknown } | null = null;

  function lastRead(t: number, error: unknown): Snapshot {
    if (current && t - current.fetchedAt < staleLimitMs) return current;
    throw error;
  }

  async function json(path: string): Promise<unknown> {
    const res = await get(new URL(path, api), { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`GET ${path}: HTTP ${res.status}`);
    return res.json();
  }

  async function model(u: Underlying, t: number): Promise<ModelData | null> {
    const last = models.get(u);
    if (last && t - last.at < modelTtlMs) return last.fit;
    // A failed request and a body that does not parse both keep the last good fit.
    const fit = await json(`/api/model/${u}`).then((raw) => parseModel(raw) ?? last?.fit ?? null, () => last?.fit ?? null);
    models.set(u, { at: t, fit });
    return fit;
  }

  async function refresh(): Promise<Snapshot> {
    const t = now();
    try {
      const [options, index, btc, eth] = await Promise.all([
        json('/api/options').then(parseOptions),
        json('/api/index-prices').then(parseIndex),
        model('BTC', t),
        model('ETH', t),
      ]);
      current = buildSnapshot({ ...options, index, bates: { BTC: btc, ETH: eth }, fetchedAt: t }, sliceCache);
      backoff = null;
      return current;
    } catch (e) {
      const failedAt = now();
      backoff = { until: failedAt + RETRY_MS, error: e };
      return lastRead(failedAt, e);
    }
  }

  return {
    async snapshot() {
      const t = now();
      if (current && t - current.fetchedAt < ttlMs) return current;
      if (backoff && t < backoff.until) return lastRead(t, backoff.error);
      inflight ??= refresh().finally(() => {
        inflight = null;
      });
      return inflight;
    },
  };
}

const Row = z.object({
  instrument_name: z.string().regex(INSTRUMENT_RE),
  underlying: z.enum(['BTC', 'ETH']),
  strike: z.number().positive(),
  expiration: z.string().refine((code) => expiryTime(code) > 0),
  days_to_expiry: z.number(),
  option_type: z.enum(['call', 'put']),
  mark_price: z.number(),
  mark_price_usd: z.number(),
  underlying_price: z.number().positive(),
  mark_iv: z.number(),
  bid_price: z.number(),
  ask_price: z.number(),
  bid_iv: z.number(),
  ask_iv: z.number(),
  open_interest: z.number(),
  volume_usd: z.number().default(0),
  delta: z.number(),
  gamma: z.number(),
  vega: z.number(),
  theta: z.number(),
  timestamp: z.string().refine((t) => Number.isFinite(Date.parse(t))),
});

export function parseOptions(raw: unknown): { rows: OptionData[]; dropped: number } {
  if (!Array.isArray(raw)) throw new Error('/api/options did not return an array');
  const rows: OptionData[] = [];
  for (const r of raw) {
    const parsed = Row.safeParse(r);
    if (parsed.success) rows.push(parsed.data);
  }
  return { rows, dropped: raw.length - rows.length };
}

export const parseIndex = (raw: unknown): Record<Underlying, number> => z.object({ BTC: z.number().positive(), ETH: z.number().positive() }).parse(raw);

const Model = z.object({
  underlying: z.string(),
  fitted_at: z.iso.datetime({ offset: true }),
  params: z.record(z.string(), z.number()).optional(),
  rmse_vol_pts: z.number().optional(),
  n: z.number().optional(),
  min_days: z.number().optional(),
});

export function parseModel(raw: unknown): ModelData | null {
  const parsed = Model.safeParse(raw);
  if (!parsed.success) return null;
  const { params, ...fit } = parsed.data;
  const known = params && Object.fromEntries(PARAM_ORDER.filter((k) => k in params).map((k) => [k, params[k]]));
  return { ...fit, ...(known && { params: known }), instruments: {} };
}

const FUTURE_SKEW_MS = 60_000;

function once<T>(f: () => T): () => T {
  let cached: { value: T } | null = null;
  return () => (cached ??= { value: f() }).value;
}

export function buildSnapshot(
  parts: { rows: OptionData[]; dropped: number; index: Record<Underlying, number>; bates: Record<Underlying, ModelData | null>; fetchedAt: number },
  sliceCache: SliceCache,
): Snapshot {
  // The newest row stamp, ignoring stamps that run ahead of the read (clock skew up to FUTURE_SKEW_MS is clamped to it).
  let asOf = 0;
  for (const r of parts.rows) {
    const t = Date.parse(r.timestamp);
    if (t <= parts.fetchedAt + FUTURE_SKEW_MS) asOf = Math.max(asOf, Math.min(t, parts.fetchedAt));
  }
  const market = (u: Underlying): UnderlyingMarket => {
    const options = parts.rows.filter((r) => r.underlying === u);
    const slices = once(() => sliceCache.build(u, options));
    const expiries = summarizeExpiries(options, u).map(
      (summary): ExpiryMarket => ({
        summary,
        rows: buildChain(options, u, summary.code),
        slice: () => slices().find((s) => s.expiry === summary.code) ?? null,
      }),
    );
    const byExpiry = new Map(expiries.map((e) => [e.summary.code, e]));
    const reference = frontExpiry(
      expiries.map((e) => e.summary),
      parts.fetchedAt,
    );
    return {
      underlying: u,
      index: parts.index[u],
      options,
      byName: new Map(options.map((o) => [o.instrument_name, o])),
      expiries,
      byExpiry,
      reference: reference ? (byExpiry.get(reference) ?? null) : null,
      bates: parts.bates[u],
      slices,
    };
  };
  return { fetchedAt: parts.fetchedAt, asOf: asOf || parts.fetchedAt, dropped: parts.dropped, markets: { BTC: market('BTC'), ETH: market('ETH') } };
}

export function findExpiry(m: UnderlyingMarket, input: string | undefined): ExpiryMarket | Failure {
  if (!m.reference) return fail('no_quotes', `No ${m.underlying} options in this read.`);
  if (input === undefined) return m.reference;
  const code = toExpiryCode(input);
  return m.byExpiry.get(code) ?? fail('unknown_expiry', `${m.underlying} expiry ${code} is not listed.`, m.expiries.map((e) => e.summary.code));
}
