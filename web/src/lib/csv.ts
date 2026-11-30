/*
 * Spreadsheet-friendly CSV (RFC 4180) that Excel, Numbers, LibreOffice and Google Sheets open as-is:
 * UTF-8 with a byte-order mark (so Excel reads accents and symbols correctly), comma separated,
 * CRLF line endings, one header row, fields quoted only when they contain a comma, quote or line break.
 * Numbers are written plainly (no thousands separators, currency symbols or exponent notation);
 * a missing value is an empty cell, never 0.
 */

export const BOM = '﻿';
export const MIME_CSV = 'text/csv;charset=utf-8';

/** How a column's values are written. Only `text` cells are guarded against formula injection. */
export type CsvKind = 'text' | 'number' | 'date';

export interface CsvColumn<R> {
  header: string;
  kind: CsvKind;
  /** Decimal places for numbers (trailing zeros are trimmed). Default 8. */
  decimals?: number;
  value: (row: R) => string | number | null | undefined;
}

/** Quotes a field when it contains a comma, a double quote or a line break (quotes are doubled). */
export function quoteField(s: string): string {
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Text that a spreadsheet would run as a formula (=, +, -, @, or a leading tab / carriage return)
 * gets a leading apostrophe, which Excel hides and treats as "this is text".
 */
export function neutralizeFormula(s: string): string {
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

/**
 * Plain decimal text, rounded to `decimals`: the shortest form that reads back as the same number
 * (64694.1, not 64694.099999999999), never exponent notation for small values, no grouping, "-0" as "0".
 */
export function plainNumber(v: number, decimals = 8): string {
  const d = Math.max(0, Math.min(20, decimals));
  const r = Number(v.toFixed(d));
  let s = String(r);
  if (/e-/i.test(s)) s = r.toFixed(d).replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' || Object.is(r, -0) ? '0' : s;
}

/** One cell, already quoted. Non-finite numbers and null / undefined / '' become an empty cell. */
export function csvCell(v: string | number | null | undefined, kind: CsvKind, decimals?: number): string {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return '';
    return kind === 'text' ? quoteField(neutralizeFormula(String(v))) : plainNumber(v, decimals);
  }
  // Strings in number/date columns are trusted labels written by the exporter itself (e.g. "unlimited", an ISO date).
  return quoteField(kind === 'text' ? neutralizeFormula(v) : v);
}

/** The whole file: BOM, a header row, then one line per row, CRLF separated. */
export function toCsv<R>(columns: CsvColumn<R>[], rows: R[]): string {
  const head = columns.map((c) => quoteField(c.header)).join(',');
  const body = rows.map((r) => columns.map((c) => csvCell(c.value(r), c.kind, c.decimals)).join(','));
  return BOM + [head, ...body].join('\r\n') + '\r\n';
}

/** ISO calendar date (YYYY-MM-DD) in UTC for a unix-ms time; empty for a missing or invalid time. */
export function isoDate(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '';
  return new Date(ms).toISOString().slice(0, 10);
}

/** ISO 8601 UTC timestamp without milliseconds ("2026-11-18T07:02:44Z"); empty when missing. */
export function isoDateTime(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '';
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}
