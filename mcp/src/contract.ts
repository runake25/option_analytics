import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { parseExpiry } from '../../web/src/lib/expiry';
import type { Underlying } from '../../web/src/lib/options';
import type { Chart } from './chart/charts';
import { liveSnapshot } from './live';
import type { Snapshot } from './market';

export const SOURCE = 'deribit';
export const STALE_MS = 60_000;

export const round = (v: number, dp: number): number => {
  const f = 10 ** dp;
  // Half away from zero, so a credit and the matching debit print the same magnitude.
  return (Math.sign(v) * Math.round(Math.abs(v) * f)) / f + 0;
};

/** Deribit IV in percent (45.5) to a decimal (0.455). null when missing or non-positive. */
export const iv = (pct: number | null | undefined): number | null => (typeof pct === 'number' && pct > 0 ? round(pct / 100, 4) : null);
export const ivDiff = (pts: number | null): number | null => (pts === null || !Number.isFinite(pts) ? null : round(pts / 100, 4));
export const usd = (v: number): number => round(v, 2);
export const prob = (p: number): number => round(Math.min(1, Math.max(0, p)), 4);
export const volPts = (v: number): number => round(v, 2);
export const contracts = (v: number): number => round(v, 1);
export const ratio = (v: number): number => round(v, 3);
export const sig4 = (v: number): number => Number(v.toPrecision(4)) + 0;
export const toDays = (ms: number): number => round(ms / 86_400_000, 2);

const wholeUsd = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const centsUsd = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function dollars(v: number): string {
  if (!Number.isFinite(v)) return 'unlimited';
  const abs = Math.abs(v);
  const body = abs >= 1_000 ? wholeUsd.format(abs) : centsUsd.format(abs);
  return `${v < 0 && body !== '0.00' ? '−' : ''}$${body}`;
}

/** Max profit or loss: a USD number, or "unbounded" (Infinity is not JSON, and null would read as unknown). */
export type Bound = number | 'unbounded';
export const bound = (v: number): Bound => (Number.isFinite(v) ? usd(v) : 'unbounded');

export interface ExpiryRef {
  expiry: string;
  expiry_code: string;
}
export function expiryRef(code: string): ExpiryRef {
  return { expiry: parseExpiry(code)?.toISOString().slice(0, 10) ?? code, expiry_code: code };
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

export function toExpiryCode(s: string): string {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return iso ? `${Number(iso[3])}${MONTHS[Number(iso[2]) - 1] ?? '---'}${iso[1].slice(2)}` : s.toUpperCase().replace(/^0/, '');
}

export const zUnderlying = z.enum(['BTC', 'ETH']);
export const zExpiryInput = z
  .string()
  .regex(/^(\d{1,2}[A-Za-z]{3}\d{2}|\d{4}-\d{2}-\d{2})$/)
  .describe('Deribit code such as 25DEC26, or ISO date 2026-12-25.');
export const zDetail = z.enum(['summary', 'full']).default('summary');
export const zPriceUsd = z.number().positive().max(1e7);
export const zIv = z.number().nullable();
export const zBound = z.union([z.number(), z.literal('unbounded')]);
export const zExpiryRef = { expiry: z.string(), expiry_code: z.string() };

export const WARNING_CODES = [
  'stale_quotes',
  'rows_dropped',
  'leg_priced_at_mark',
  'floor_quote',
  'multi_expiry_measured_at_first',
  'svi_fit_missing',
  'svi_butterfly_arb',
  'bates_unavailable',
  'fit_param_at_bound',
  'distribution_lognormal_fallback',
  'level_outside_quoted_strikes',
  'rr25_unavailable',
  'no_entry_prices',
] as const;
export type WarningCode = (typeof WARNING_CODES)[number];
export type Warning = WarningCode | `${WarningCode}: ${string}`;
export const warn = (code: WarningCode, subject?: string): Warning => (subject ? `${code}: ${subject}` : code);

export const ERROR_CODES = [
  'unknown_expiry',
  'unknown_strike',
  'no_such_option',
  'invalid_size',
  'duplicate_leg',
  'no_option_legs',
  'no_quotes',
  'invalid_link',
  'invalid_input',
  'unknown_instrument',
  'mixed_underlyings',
  'history_unavailable',
  'upstream_unavailable',
  'internal_error',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];
export interface ToolError {
  code: ErrorCode;
  message: string;
  valid?: Array<string | number>;
  legs?: LegError[];
}
export type LegError = { leg: number } & Omit<ToolError, 'legs'>;

export interface Success<D> {
  ok: true;
  underlying: Underlying;
  summary: string;
  data: D;
  warnings: Warning[];
  links?: { builder: string };
  /** Pictures of the same numbers; the server rasterizes them to PNG image blocks after the text. */
  charts?: Chart[];
}
export interface Failure {
  ok: false;
  error: ToolError;
}
export type Outcome<D> = Success<D> | Failure;

export const fail = (code: ErrorCode, message: string, valid?: Array<string | number>): Failure => ({
  ok: false,
  error: valid ? { code, message, valid } : { code, message },
});

/** Published outputSchema: the success envelope around this tool's data. Failures are isError results, not validated. */
export function envelopeShape<D extends z.ZodType>(tool: string, data: D) {
  return {
    ok: z.literal(true),
    tool: z.literal(tool),
    as_of: z.string().describe('Newest quote time in this read, UTC ISO.'),
    source: z.literal(SOURCE),
    underlying: zUnderlying,
    index_usd: z.number().describe('Deribit index of the underlying.'),
    summary: z.string(),
    data,
    warnings: z.array(z.string()),
    links: z.object({ builder: z.url() }).optional(),
  };
}

export function toCallResult(tool: string, snap: Snapshot, outcome: Outcome<unknown>, now: number): CallToolResult {
  if (!outcome.ok) return failureResult(tool, outcome);
  const warnings = [
    ...(now - snap.asOf > STALE_MS ? [warn('stale_quotes')] : []),
    ...(snap.dropped ? [warn('rows_dropped', String(snap.dropped))] : []),
    ...outcome.warnings,
  ];
  const envelope = {
    ok: true,
    tool,
    as_of: new Date(snap.asOf).toISOString(),
    source: SOURCE,
    underlying: outcome.underlying,
    index_usd: usd(snap.markets[outcome.underlying].index),
    summary: outcome.summary,
    data: outcome.data,
    warnings: [...new Set(warnings)],
    ...(outcome.links && { links: outcome.links }),
  };
  return { structuredContent: envelope, content: [{ type: 'text', text: JSON.stringify(envelope) }] };
}

/** isError with the error envelope as text only: SDK clients validate any structuredContent against the success schema. */
export function failureResult(tool: string, failure: Failure): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, tool, error: failure.error }) }] };
}

export interface Ctx {
  snapshot: Snapshot;
  now: number;
  site: URL;
  /** What the tool's `load` fetched, for the few tools that read more than the market snapshot. */
  loaded?: unknown;
}

/**
 * A schema pair plus a pure function of one market read. `run` uses method syntax on purpose: method parameters are
 * bivariant, so tools with different inputs fit one `readonly Tool[]` registry without `any`.
 */
export interface Tool<I extends z.ZodRawShape = z.ZodRawShape, D extends z.ZodType = z.ZodType> {
  name: string;
  title: string;
  description: string;
  input: I;
  data: D;
  /** Optional async read beside the market snapshot (get_history). A Failure ends the call; anything else reaches run as ctx.loaded. */
  load?(deps: { api: URL; fetch?: typeof fetch }, input: z.infer<z.ZodObject<I>>): Promise<unknown>;
  run(ctx: Ctx, input: z.infer<z.ZodObject<I>>): Outcome<z.infer<D>>;
}
/** Every tool runs against the read as it stands at ctx.now: expiries settled since the read are gone (see liveSnapshot). */
export const defineTool = <I extends z.ZodRawShape, D extends z.ZodType>(t: Tool<I, D>): Tool<I, D> => ({
  ...t,
  run: (ctx, input) => t.run({ ...ctx, snapshot: liveSnapshot(ctx.snapshot, ctx.now) }, input),
});

export const inputSchema = <I extends z.ZodRawShape>(t: Tool<I>) => z.strictObject(t.input);
