import type { OptionData } from '../../types';
import { toCsv, type CsvColumn } from '../../lib/csv';

export function relTime(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

/** Every field of every contract, as spreadsheet CSV (BOM, plain numbers, empty cells for missing fields). */
export function chainCsv(options: OptionData[]): string {
  const keys: string[] = [];
  for (const o of options) for (const k of Object.keys(o)) if (!keys.includes(k)) keys.push(k);
  const field = (o: OptionData, k: string) => (o as unknown as Record<string, unknown>)[k];
  const columns: CsvColumn<OptionData>[] = keys.map((k) => {
    const numeric = options.some((o) => typeof field(o, k) === 'number');
    return {
      header: k,
      kind: numeric ? 'number' : 'text',
      decimals: 12,
      value: (o) => {
        const v = field(o, k);
        return typeof v === 'number' || typeof v === 'string' ? v : v === undefined || v === null ? null : String(v);
      },
    };
  });
  return toCsv(columns, options);
}

/** Local calendar date as YYYY-MM-DD, for file names (toISOString would give the UTC date). */
export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
