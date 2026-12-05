/* Audit checks for the chain search and expiry parsing. Run:
 *   npx esbuild src/lib/options.check.ts --bundle --platform=node --outfile=/tmp/optionscheck.js && node /tmp/optionscheck.js
 * Each test is named after its finding in .audit/findings-webmath.md and fails until the bug is fixed.
 */
import type { OptionData } from '../types';
import { parseExpiry } from './expiry';
import { parseQuery, searchOptions } from './options';

let failed = 0;
let passed = 0;
function test(name: string, body: () => void): void {
  try {
    body();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${(e as Error).message}`);
  }
}
function expect(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}

function opt(strike: number, type: 'call' | 'put', over: Partial<OptionData> = {}, expiry = '25DEC26'): OptionData {
  return {
    instrument_name: `BTC-${expiry}-${strike}-${type === 'call' ? 'C' : 'P'}`,
    underlying: 'BTC',
    strike,
    expiration: expiry,
    days_to_expiry: 20,
    option_type: type,
    mark_price: 0.01,
    mark_price_usd: 700,
    underlying_price: 70_000,
    mark_iv: 50,
    bid_price: 0.0098,
    ask_price: 0.0102,
    bid_iv: 49,
    ask_iv: 51,
    open_interest: 100,
    volume_usd: 1000,
    delta: 0.3,
    gamma: 0.0001,
    vega: 30,
    theta: -20,
    timestamp: '',
    ...over,
  };
}

test('webmath-07: a thousands-separated strike ("70,000") is read as one strike', () => {
  // parseQuery has code for it (tok.replace(/,/g, '')) but the tokenizer splits on commas first.
  const q = parseQuery('btc 70,000 call dec');
  expect(q.strike === 70_000 && q.text.length === 0, `got strike ${q.strike}, leftover text ${JSON.stringify(q.text)}; "70" would then match every contract name containing "70"`);
  const e = parseQuery('eth 2,000');
  expect(e.strike === 2000 && e.text.length === 0, `"eth 2,000" gave strike ${e.strike}, text ${JSON.stringify(e.text)}`);
});

test('webmath-08: a month-plus-year query ("dec26") finds the December 2026 contracts', () => {
  const list = [opt(70_000, 'call'), opt(70_000, 'put'), opt(70_000, 'call', {}, '26MAR27')];
  const hits = searchOptions(list, parseQuery('btc dec26')).map((o) => o.instrument_name);
  expect(hits.length === 2 && hits.every((n) => n.includes('25DEC26')), `"btc dec26" returned ${JSON.stringify(hits)}, expected both 25DEC26 contracts`);
});

test('webmath-09: the exact strike ranks first even when a neighbour within 1% is more liquid', () => {
  // searchOptions documents "exact strike first, then most liquid", but buckets distance in 2% steps.
  const exact = opt(70_000, 'call', { open_interest: 1, volume_usd: 0 });
  const busier = opt(70_500, 'call', { open_interest: 500, volume_usd: 50_000 });
  const hits = searchOptions([busier, exact], parseQuery('btc 70k call'));
  expect(hits[0]?.strike === 70_000, `first hit is ${hits[0]?.strike}; the 70,000 contract that was asked for is ranked ${hits.findIndex((o) => o.strike === 70_000) + 1}`);
});

test('webmath-10: parseExpiry rejects calendar dates that do not exist', () => {
  for (const code of ['31FEB26', '30FEB26', '0DEC26', '32DEC26', '31APR26']) {
    const d = parseExpiry(code);
    expect(d === null, `${code} parsed as ${d?.toISOString()}; the date rolls into another month instead of being rejected`);
  }
});

console.log(`options.check: ${passed} passed, ${failed} failed`);
if (failed) throw new Error(`${failed} check(s) failed`);
