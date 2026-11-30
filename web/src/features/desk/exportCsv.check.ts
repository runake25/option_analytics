/* Self-check for the CSV writer and the desk exports. Run from web/:
 *   npx esbuild src/features/desk/exportCsv.check.ts --bundle --platform=node --outfile=/tmp/exportcsv.js && node /tmp/exportcsv.js
 */
import type { OptionData } from '../../types';
import type { Book } from '../../store/workspace';
import type { BookStats } from './bookStats';
import { BOM, csvCell, neutralizeFormula, plainNumber, quoteField, toCsv } from '../../lib/csv';
import { BOOK_COLUMNS, booksCsv, legKind, POSITION_COLUMNS, positionRows, positionsCsv, slug, type PriceContext } from './exportCsv';

let failures = 0;
let passes = 0;
function ok(cond: unknown, msg: string): void {
  if (cond) passes++;
  else {
    failures++;
    console.error('FAIL:', msg);
  }
}
const eq = (a: unknown, b: unknown, msg: string) => ok(a === b, `${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);

/** Minimal RFC 4180 reader, to check that what we write parses back to the same cells. */
function parse(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\r' && text[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

// ---------- lib/csv ----------
eq(quoteField('plain'), 'plain', 'plain field unquoted');
eq(quoteField('a,b'), '"a,b"', 'comma quoted');
eq(quoteField('say "hi"'), '"say ""hi"""', 'quotes doubled');
eq(quoteField('two\nlines'), '"two\nlines"', 'LF quoted');
eq(quoteField('two\r\nlines'), '"two\r\nlines"', 'CRLF quoted');

for (const s of ['=SUM(A1:A2)', '+1', '-1', '@cmd', '\tx', '\rx']) eq(neutralizeFormula(s), `'${s}`, `formula guard on ${JSON.stringify(s)}`);
eq(neutralizeFormula('Iron condor'), 'Iron condor', 'ordinary text unchanged');
eq(neutralizeFormula('a=b'), 'a=b', 'only a leading trigger counts');

eq(csvCell(-1234.5, 'number', 2), '-1234.5', 'negative numbers are never prefixed');
eq(csvCell(-0.25, 'number'), '-0.25', 'negative fraction stays a number');
eq(csvCell('=HYPERLINK("x")', 'text'), `"'=HYPERLINK(""x"")"`, 'formula text is guarded and quoted');
eq(csvCell('-5% hedge', 'text'), "'-5% hedge", 'text starting with minus is guarded');
eq(csvCell(null, 'number'), '', 'null is an empty cell');
eq(csvCell(undefined, 'text'), '', 'undefined is an empty cell');
eq(csvCell(NaN, 'number'), '', 'NaN is an empty cell');
eq(csvCell(Infinity, 'number'), '', 'Infinity is an empty cell');
eq(csvCell(0, 'number'), '0', 'zero stays 0');
eq(plainNumber(1234567.891, 2), '1234567.89', 'no thousands separators');
eq(plainNumber(0.00000012, 10), '0.00000012', 'no exponent notation');
eq(plainNumber(3, 4), '3', 'trailing zeros trimmed');
eq(plainNumber(-0.000001, 2), '0', 'negative zero written as 0');
eq(plainNumber(1e21, 2), '1e+21', 'absurd numbers stay parseable');
eq(plainNumber(64694.099999999999, 12), '64694.1', 'no binary float noise');
eq(plainNumber(1.23456789, 4), '1.2346', 'rounded to decimals');
eq(plainNumber(-1.5e-9, 12), '-0.0000000015', 'tiny negative without exponent');

const tiny = toCsv<{ a: string; b: number | null }>(
  [
    { header: 'a', kind: 'text', value: (r) => r.a },
    { header: 'b', kind: 'number', value: (r) => r.b },
  ],
  [
    { a: 'x', b: 1 },
    { a: 'y, "z"', b: null },
  ],
);
ok(tiny.startsWith(BOM), 'file starts with a BOM');
eq(tiny.charCodeAt(0), 0xfeff, 'BOM is U+FEFF');
ok(tiny.endsWith('\r\n'), 'file ends with CRLF');
eq(tiny, `${BOM}a,b\r\nx,1\r\n"y, ""z""",\r\n`, 'whole small file');
ok(new TextEncoder().encode(tiny).slice(0, 3).join(',') === '239,187,191', 'UTF-8 BOM bytes EF BB BF');

// ---------- desk exports ----------
const NOW = Date.UTC(2026, 10, 18, 8);
function opt(name: string, over: Partial<OptionData> = {}): OptionData {
  const [u, exp, k, cp] = name.split('-');
  return {
    instrument_name: name,
    underlying: u,
    strike: Number(k),
    expiration: exp,
    days_to_expiry: 30,
    option_type: cp === 'C' ? 'call' : 'put',
    mark_price: 0.03,
    mark_price_usd: 2000,
    underlying_price: 70_000,
    mark_iv: 50,
    bid_price: 0.029,
    ask_price: 0.031,
    bid_iv: 49,
    ask_iv: 51,
    open_interest: 100,
    volume_usd: 0,
    delta: 0.5,
    gamma: 0.00002,
    vega: 80,
    theta: -40,
    timestamp: '',
    ...over,
  };
}
const CALL = 'BTC-25DEC26-70000-C';
const PUT = 'BTC-25DEC26-60000-P';
const GONE = 'BTC-30OCT26-50000-P';
const byName = new Map<string, OptionData>([
  [CALL, opt(CALL)],
  [PUT, opt(PUT, { delta: -0.2, mark_price_usd: 700, bid_price: 0.0095, ask_price: 0.0105 })],
]);
const ctx: PriceContext = { byName, mode: 'mark', index: { BTC: 70_000, ETH: 3000 } };

const covered: Book = {
  id: 'b1',
  name: 'Covered call, "test"',
  note: '=cmd|/c calc!A1\nsecond line',
  createdAt: NOW,
  updatedAt: NOW,
  legs: [
    { instrument: 'BTC-PERPETUAL', side: 1, qty: 1, entryPrice: 68_000, entryAt: NOW },
    { instrument: CALL, side: -1, qty: 1, entryPrice: 2100, entryAt: NOW },
  ],
};
const stale: Book = { id: 'b2', name: '-hedge', createdAt: NOW, updatedAt: NOW, legs: [{ instrument: GONE, side: 1, qty: 0.5, entryPrice: 300 }, { instrument: PUT, side: 1, qty: 2 }] };

eq(legKind(covered.legs[0]), 'underlying', 'perpetual leg is the underlying kind');
eq(legKind(covered.legs[1]), 'option', 'option leg kind');

const rows = positionRows([covered, stale], ctx);
eq(rows.length, 4, 'one row per leg across books');
const [u, c, g, p] = rows;
eq(u.type, 'underlying', 'underlying type');
eq(u.strike, null, 'underlying has no strike');
eq(u.expiry, '', 'underlying has no expiry');
eq(u.iv, null, 'underlying has no IV');
eq(u.mark, 70_000, 'underlying marked at the index');
eq(u.pnl, 2000, 'underlying P&L = qty x (index - entry)');
eq(u.delta, 1, 'underlying delta 1 per coin');
eq(c.expiry, '2026-12-25', 'option expiry as ISO date');
eq(c.strike, 70_000, 'option strike');
eq(c.side, 'short', 'short side');
eq(c.pnl, 100, 'short call P&L at the mark = -(2000 - 2100)');
eq(c.delta, -0.5, 'position delta is signed by side');
eq(c.vega, -80, 'position vega signed');
eq(g.mark, null, 'missing quote: mark empty, not 0');
eq(g.pnl, null, 'missing quote: P&L empty');
eq(g.entry, 300, 'missing quote keeps the recorded entry');
eq(g.expiry, '2026-10-30', 'missing quote still has its expiry');
eq(p.entry, 700, 'leg without an entry price is valued at the live quote');

const pos = positionsCsv([covered, stale], ctx);
ok(pos.startsWith(BOM), 'positions CSV has a BOM');
const parsed = parse(pos.slice(1));
eq(parsed.length, 5, 'header + 4 legs');
eq(parsed[0].join(','), POSITION_COLUMNS.map((col) => col.header).join(','), 'positions header row');
ok(parsed.every((r) => r.length === POSITION_COLUMNS.length), 'every positions row has every column');
const col = (name: string) => POSITION_COLUMNS.findIndex((x) => x.header === name);
eq(parsed[1][col('book')], 'Covered call, "test"', 'book name with comma and quotes round-trips');
eq(parsed[1][col('note')], "'=cmd|/c calc!A1\nsecond line", 'note is formula-guarded and keeps its newline');
eq(parsed[1][col('strike_usd')], '', 'underlying strike cell empty');
eq(parsed[1][col('iv_pct')], '', 'underlying IV cell empty');
eq(parsed[1][col('type')], 'underlying', 'underlying type cell');
eq(parsed[2][col('pnl_usd')], '100', 'plain P&L number');
eq(parsed[2][col('delta_coins')], '-0.5', 'negative number not prefixed');
eq(parsed[2][col('gamma_usd_per_1pct')], '-980', 'gamma per 1% = k x gamma x S^2 / 100');
eq(parsed[3][col('mark_price_usd')], '', 'missing quote cell empty');
eq(parsed[3][col('book')], "'-hedge", 'book name starting with minus is guarded');
eq(parsed[1][col('entered_at_utc')], '2026-11-18T08:00:00Z', 'ISO UTC timestamp');
ok(!/\$|\d,\d{3}/.test(parsed.slice(1).map((r) => r.filter((_, i) => POSITION_COLUMNS[i].kind === 'number').join('|')).join('\n')), 'no currency symbols or thousands separators in numbers');

// Books summary
const ZERO = { delta: 0, deltaUsd: 0, gamma: 0, vega: 0, theta: 0 };
const stats: BookStats[] = [
  { book: covered, underlying: 'BTC', spot: 70_000, legs: 2, ready: true, missing: 0, netCost: -2100 + 68_000, pnl: 2100, greeks: { delta: 0.5, deltaUsd: 35_000, gamma: -0.00002, vega: -80, theta: 40 } },
  { book: stale, underlying: 'BTC', spot: 70_000, legs: 2, ready: true, missing: 1, netCost: 1400, pnl: 0, greeks: { ...ZERO, delta: -0.4 } },
  { book: { id: 'b3', name: 'Empty', createdAt: NOW, updatedAt: NOW, legs: [] }, underlying: 'BTC', spot: 0, legs: 0, ready: true, missing: 0, netCost: 0, pnl: 0, greeks: ZERO },
];
const sum = parse(booksCsv(stats, ctx).slice(1));
const bc = (name: string) => BOOK_COLUMNS.findIndex((x) => x.header === name);
eq(sum.length, 4, 'header + 3 books');
eq(sum[0].join(','), BOOK_COLUMNS.map((x) => x.header).join(','), 'books header row');
ok(sum.every((r) => r.length === BOOK_COLUMNS.length), 'every books row has every column');
eq(sum[1][bc('net_cost_usd')], '65900', 'net cost plain');
eq(sum[1][bc('max_profit_at_expiry_usd')] !== '' && sum[1][bc('max_profit_at_expiry_usd')] !== 'unlimited', true, 'covered call has a finite max profit');
eq(sum[1][bc('max_loss_at_expiry_usd')].startsWith('-'), true, 'covered call max loss is a negative P&L');
eq(sum[2][bc('max_profit_at_expiry_usd')], '', 'max profit empty while a leg is unpriced');
eq(sum[2][bc('legs_unpriced')], '1', 'unpriced legs counted');
eq(sum[3][bc('pnl_usd')], '', 'empty book: P&L empty, not 0');
eq(sum[3][bc('legs')], '0', 'empty book: legs 0');

// A long call alone has unlimited upside.
const longCall: Book = { id: 'b4', name: 'Long call', createdAt: NOW, updatedAt: NOW, legs: [{ instrument: CALL, side: 1, qty: 1, entryPrice: 2000 }] };
const lc = parse(booksCsv([{ book: longCall, underlying: 'BTC', spot: 70_000, legs: 1, ready: true, missing: 0, netCost: 2000, pnl: 0, greeks: ZERO }], ctx).slice(1));
eq(lc[1][bc('max_profit_at_expiry_usd')], 'unlimited', 'unbounded upside written as "unlimited"');

eq(slug('Covered call #2'), 'covered-call-2', 'slug');
eq(slug('***'), 'book', 'slug fallback');
eq(slug('Café straddle'), 'cafe-straddle', 'slug strips accents');

console.log(`${passes} passed, ${failures} failed`);
if (failures) throw new Error(`exportCsv.check: ${failures} check(s) failed`);
