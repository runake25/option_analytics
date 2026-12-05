// view_position: the Builder link decoder against builderLink and the site's own decoder, and the analysis and P&L it returns.
import { decodeSharedBook, encodeSharedBook } from '../../web/src/features/builder/share';
import type { Leg } from '../../web/src/position/model';
import { builderLink, parseBuilderLink, resolveBook } from './book';
import { inputSchema, type Ctx, type Failure, type Outcome } from './contract';
import { FIXTURE_NOW, FIXTURE_SITE, fixtureSnapshot } from './testdata';
import { TOOLS } from './tools';

let failures = 0;
let passes = 0;
function ok(cond: unknown, msg: string): void {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);
  if (cond) passes++;
  else failures++;
}

const snap = fixtureSnapshot();
const ctx: Ctx = { snapshot: snap, now: FIXTURE_NOW, site: FIXTURE_SITE };
type Wire = Record<string, any>;
function run(name: string, args: Record<string, unknown>): Outcome<Wire> & { charts?: Array<{ model: { vlines: Array<{ kind: string; x: number }> } }> } {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  return tool.run(ctx, inputSchema(tool).parse(args)) as Outcome<Wire>;
}
const good = (o: Outcome<Wire>) => {
  if (!o.ok) throw new Error(o.error.message);
  return o;
};
const code = (o: Outcome<Wire>) => (o.ok ? 'ok' : o.error.code);

const legs = [
  { side: 'long', type: 'put', strike: 45000, expiry: '25DEC26', size: 0.1 },
  { side: 'short', type: 'put', strike: 50000, expiry: '25DEC26', size: 0.1 },
  { side: 'short', type: 'call', strike: 58000, expiry: '25DEC26', size: 0.1 },
  { side: 'long', type: 'call', strike: 62000, expiry: '25DEC26', size: 0.1 },
  { side: 'long', type: 'underlying', size: 0.5 },
];
const book = resolveBook(snap, { underlying: 'BTC', legs: legs as never, pricing: 'market', name: 'Condor & coins' }, FIXTURE_NOW);
if ('ok' in book) throw new Error(book.error.message);
const link = builderLink(book, FIXTURE_SITE);
const payload = new URL(link).searchParams.get('share') ?? '';
const strip = (l: readonly Leg[]) => l.map(({ instrument, side, qty, entryPrice }) => ({ instrument, side, qty, entryPrice }));

// Decoder: the inverse of builderLink, and the same answer as the web app's own decoder.
const parsed = parseBuilderLink(link);
ok(!('ok' in parsed) && JSON.stringify(strip(parsed.legs)) === JSON.stringify(strip(book.legs)) && parsed.name === book.name, 'parseBuilderLink(builderLink(book)) gives back the name, legs, sizes and entry prices');
const web = decodeSharedBook(payload);
ok(!('ok' in parsed) && web !== null && JSON.stringify(parsed.legs) === JSON.stringify(web.legs) && parsed.name === web.name, "it agrees with the web app's decodeSharedBook on the same payload");
for (const [label, input] of [
  ['bare payload', payload],
  ['share= query', `share=${payload}`],
  ['?share= query', `?share=${payload}&utm=x`],
  ['another origin with a hash and spaces', `  http://localhost:5173/builder?foo=1&share=${payload}#top  `],
] as const) {
  const p = parseBuilderLink(input);
  ok(!('ok' in p) && p.legs.length === book.legs.length, `a ${label} parses`);
}
for (const [label, input] of [
  ['an empty share', 'https://optiondashboard.site/builder'],
  ['text', 'put the iron condor on'],
  ['a truncated payload', payload.slice(0, 20)],
  ['a corrupted payload', `${payload.slice(0, 30)}!!${payload.slice(32)}`],
  ['an oversized payload', 'A'.repeat(9000)],
] as const) {
  const p = parseBuilderLink(input);
  ok('ok' in p && p.error.code === 'invalid_link', `${label} is invalid_link`);
}
const dup = encodeSharedBook('dup', [{ instrument: 'BTC-25DEC26-55000-C', side: 1, qty: 0.1 }, { instrument: 'BTC-25DEC26-55000-C', side: 1, qty: 0.1 }]);
ok('ok' in parseBuilderLink(dup), 'a link the site would reject (duplicate leg) is rejected here too');

// view_position over a price_strategy link: same analysis.
const ps = good(run('price_strategy', { underlying: 'BTC', legs, pricing: 'market', name: 'Condor & coins' }));
const vp = good(run('view_position', { link: ps.links?.builder, pricing: 'market' }));
const same = ['net_premium_usd', 'fees_usd', 'max_profit_usd', 'max_loss_usd', 'breakevens_usd', 'pop_prob', 'pop_method', 'pop_flat_prob', 'greeks'];
ok(same.every((k) => JSON.stringify(ps.data[k]) === JSON.stringify(vp.data[k])), 'view_position on a price_strategy link repeats its premium, max profit and loss, breakevens, PoP and greeks');
ok(vp.links?.builder === ps.links?.builder, 'and gives back the same Builder link');
ok(vp.data.source === 'link' && vp.data.entry_prices_recorded === true, 'the link carries entry prices');
const vpc = vp.charts?.[0];
ok(!!vpc && JSON.stringify(vpc.model.vlines.filter((v) => v.kind === 'breakeven').map((v) => v.x)) === JSON.stringify(ps.charts?.[0]?.model.vlines.filter((v) => v.kind === 'breakeven').map((v) => v.x)), 'the position chart marks the same breakevens');

// P&L against live marks, recomputed from the fixture quotes.
const mk = good(run('view_position', { link: ps.links?.builder }));
const byName = snap.markets.BTC.byName;
let want = 0;
let legsOk = true;
for (const l of mk.data.legs) {
  const mark = l.type === 'underlying' ? snap.markets.BTC.index : (byName.get(l.instrument)?.mark_price_usd ?? NaN);
  const pnl = (l.side === 'long' ? 1 : -1) * l.size * (mark - l.entry_price_usd);
  want += pnl;
  legsOk &&= Math.abs(pnl - l.unrealised_pnl_usd) < 0.02 && Math.abs(l.close_price_usd - mark) < 0.01;
}
ok(legsOk, 'each leg: unrealised P&L = side × size × (live mark − entry price)');
ok(Math.abs(want - mk.data.unrealised_pnl_usd) < 0.05, `total unrealised ${mk.data.unrealised_pnl_usd} is the sum of the legs (${want.toFixed(2)})`);
ok(mk.summary.includes('Unrealised P&L since entry'), 'the summary quotes it');

// A hand-made link with known entries.
const mark55 = byName.get('BTC-25DEC26-55000-C')?.mark_price_usd ?? 0;
const mine = encodeSharedBook('Long call', [{ instrument: 'BTC-25DEC26-55000-C', side: 1, qty: 0.2, entryPrice: 1000 }]);
const known = good(run('view_position', { link: `https://optiondashboard.site/builder?share=${mine}` }));
ok(Math.abs(known.data.unrealised_pnl_usd - 0.2 * (mark55 - 1000)) < 0.01 && known.data.legs[0].entry_price_usd === 1000, `a long call entered at 1000 is worth ${(0.2 * (mark55 - 1000)).toFixed(2)} against the mark ${mark55}`);
const shortSide = encodeSharedBook('Short call', [{ instrument: 'BTC-25DEC26-55000-C', side: -1, qty: 0.2, entryPrice: 1000 }]);
const shortPnl = good(run('view_position', { link: shortSide })).data.unrealised_pnl_usd;
ok(Math.abs(shortPnl + known.data.unrealised_pnl_usd) < 0.02, 'a short at the same entry has the opposite P&L');

// No entry prices.
const bare = good(run('view_position', { link: encodeSharedBook('No entries', [{ instrument: 'BTC-25DEC26-55000-C', side: 1, qty: 0.1 }]) }));
ok(bare.data.entry_prices_recorded === false && bare.data.unrealised_pnl_usd === null && bare.data.legs[0].unrealised_pnl_usd === null && bare.warnings.includes('no_entry_prices: the link has none for some legs; they are valued at live prices'), 'a link without entry prices gives no P&L since entry, and says so');

// Legs path.
const viaLegs = good(run('view_position', { underlying: 'BTC', legs, pricing: 'market' }));
ok(viaLegs.data.source === 'legs' && viaLegs.data.unrealised_pnl_usd === null && JSON.stringify(viaLegs.data.breakevens_usd) === JSON.stringify(ps.data.breakevens_usd), 'legs give the price_strategy analysis and no P&L since entry');

// Failures.
const expired = encodeSharedBook('Gone', [{ instrument: 'BTC-27NOV25-70000-C', side: 1, qty: 0.1, entryPrice: 100 }]);
const gone = run('view_position', { link: expired }) as Failure;
ok(code(gone) === 'unknown_instrument' && !gone.ok && gone.error.message.includes('BTC-27NOV25-70000-C'), 'an expired option in the link is unknown_instrument and named');
const mixed = run('view_position', { link: encodeSharedBook('Mixed', [{ instrument: 'BTC-25DEC26-55000-C', side: 1, qty: 0.1 }, { instrument: 'ETH-25DEC26-2000-C', side: 1, qty: 1 }]) });
ok(code(mixed) === 'mixed_underlyings', 'BTC and ETH legs in one link are mixed_underlyings');
ok(code(run('view_position', { link: encodeSharedBook('Coins', [{ instrument: 'BTC-PERPETUAL', side: 1, qty: 1 }]) })) === 'no_option_legs', 'a link of coins only is no_option_legs');
ok(code(run('view_position', {})) === 'invalid_input' && code(run('view_position', { link, underlying: 'BTC', legs })) === 'invalid_input', 'link and legs are exclusive, and one is required');
ok(code(run('view_position', { link: 'nonsense' })) === 'invalid_link', 'nonsense is invalid_link');

console.log(`position.check: ${passes} passed, ${failures} failed`);
if (failures) throw new Error(`${failures} check(s) failed`);
