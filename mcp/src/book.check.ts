import { decodeSharedBook } from '../../web/src/features/builder/share';
import { isFloorQuote } from '../../web/src/lib/options';
import { analyze, valueBook } from '../../web/src/position/model';
import { builderLink, cleanName, reportBook, resolveBook, type Book, type BookSpec, type LegSpec } from './book';
import type { ErrorCode, Failure } from './contract';
import { FIXTURE_NOW, FIXTURE_SITE, fixtureSnapshot } from './testdata';

let failures = 0;
let passes = 0;
function ok(cond: unknown, msg: string): void {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);
  if (cond) passes++;
  else failures++;
}

const snap = fixtureSnapshot();
const btc = snap.markets.BTC;
const resolve = (legs: LegSpec[], name?: string): Book | Failure => resolveBook(snap, { underlying: 'BTC', pricing: 'market', legs, name } satisfies BookSpec, FIXTURE_NOW);
const failsWith = (r: Book | Failure, code: ErrorCode): Failure | null => ('ok' in r && r.error.code === code ? r : null);

const bearCall = resolve(
  [
    { side: 'short', type: 'call', strike: 55000, expiry: '25DEC26', size: 0.1 },
    { side: 'long', type: 'call', strike: 60000, expiry: '25DEC26', size: 0.1 },
  ],
  'Bear call 55/60',
);
ok(!('ok' in bearCall), 'a listed bear call spread resolves');
if (!('ok' in bearCall)) {
  const link = new URL(builderLink(bearCall, FIXTURE_SITE));
  ok(link.origin === FIXTURE_SITE.origin && link.pathname === '/builder', `the link opens the Builder: ${link.origin}${link.pathname}`);
  const shared = decodeSharedBook(link.searchParams.get('share') ?? '');
  ok(shared?.name === 'Bear call 55/60', "the site's decodeSharedBook reads the book name back");
  const same =
    shared !== null &&
    shared.legs.length === bearCall.legs.length &&
    bearCall.legs.every((l, i) => {
      const s = shared.legs[i];
      return s.instrument === l.instrument && s.side === l.side && s.qty === l.qty && l.entryPrice !== undefined && s.entryPrice === l.entryPrice;
    });
  ok(same, 'the link decodes to the same legs, sides, sizes and entry prices');
  if (shared) {
    const report = reportBook(bearCall, FIXTURE_NOW, 41);
    const opened = valueBook(shared.legs, btc.byName, { BTC: btc.index }, 'market', 'BTC', FIXTURE_NOW);
    const a = analyze(opened.active, opened.spot, opened.linear, FIXTURE_NOW);
    ok(
      a &&
        opened.netCost === report.value.netCost &&
        opened.fees === report.value.fees &&
        a.maxProfit === report.analysis.maxProfit &&
        a.maxLoss === report.analysis.maxLoss &&
        a.breakevens.join() === report.analysis.breakevens.join(),
      'the Builder values the decoded book to the same net cost, fees, max profit, max loss and breakevens',
    );
  }
}

const iso = resolve([{ side: 'long', type: 'put', strike: 50000, expiry: '2026-12-25', size: 1 }]);
const code = resolve([{ side: 'long', type: 'put', strike: 50000, expiry: '25dec26', size: 1 }]);
ok(!('ok' in iso) && !('ok' in code) && iso.legs[0].instrument === 'BTC-25DEC26-50000-P' && code.legs[0].instrument === iso.legs[0].instrument, 'ISO date and Deribit code name the same expiry');

const offStep = failsWith(resolve([{ side: 'long', type: 'call', strike: 55000, expiry: '25DEC26', size: 0.15 }]), 'invalid_size');
ok(offStep?.error.valid?.join() === '0.1,0.2', `an off-step size is rejected with the nearest valid sizes: ${JSON.stringify(offStep?.error)}`);

const strike = failsWith(resolve([{ side: 'long', type: 'call', strike: 55500, expiry: '25DEC26', size: 0.1 }]), 'unknown_strike');
const listed = new Set(btc.byExpiry.get('25DEC26')?.rows.map((r) => r.strike));
const near = strike?.error.valid ?? [];
ok(
  near.length === 10 && near.includes(55000) && near.includes(56000) && near.every((s) => typeof s === 'number' && listed.has(s)),
  `an unlisted strike is rejected with the ten nearest listed strikes: ${JSON.stringify(strike?.error)}`,
);
ok(strike?.error.legs === undefined, 'one bad leg carries no per-leg list');

const twoBad = failsWith(
  resolve([
    { side: 'long', type: 'call', strike: 55500, expiry: '25DEC26', size: 0.1 },
    { side: 'long', type: 'call', strike: 60000, expiry: '25DEC26', size: 0.1 },
    { side: 'short', type: 'call', strike: 62000, expiry: '25DEC26', size: 0.15 },
  ]),
  'unknown_strike',
);
ok(
  twoBad?.error.legs?.map((l) => `${l.leg} ${l.code}`).join() === '1 unknown_strike,3 invalid_size' && twoBad.error.message.startsWith('leg 1:'),
  `two bad legs return both errors, the first on top: ${JSON.stringify(twoBad?.error.legs?.map((l) => [l.leg, l.code, l.valid]))}`,
);

const ethStrike = failsWith(resolve([{ side: 'short', type: 'call', strike: 1700, expiry: '25DEC26', size: 0.1 }]), 'unknown_strike');
ok(
  ethStrike?.error.message.includes('that strike is listed on ETH: price each underlying in its own call'),
  `a strike listed only on the other underlying says so: ${ethStrike?.error.message}`,
);

function nearestByDelta(type: 'call' | 'put', target: number): void {
  const r = resolve([{ side: 'short', type, delta: target, expiry: '25DEC26', size: 0.1 }]);
  const candidates = btc.options.filter((o) => o.expiration === '25DEC26' && o.option_type === type && !isFloorQuote(o));
  const picked = 'ok' in r ? undefined : btc.byName.get(r.legs[0].instrument);
  ok(
    !('ok' in r) &&
      picked !== undefined &&
      candidates.includes(picked) &&
      candidates.every((o) => Math.abs(picked.delta - target) <= Math.abs(o.delta - target)) &&
      r.deltaTargets.get(picked.instrument_name) === target,
    `a ${target} delta ${type} resolves to the listed strike with the nearest mark delta: ${picked?.instrument_name} at ${picked?.delta} of ${candidates.length}`,
  );
}
nearestByDelta('put', -0.16);
nearestByDelta('call', 0.16);
nearestByDelta('call', 0.5);

const expiry = failsWith(resolve([{ side: 'long', type: 'call', strike: 55000, expiry: '30FEB26', size: 0.1 }]), 'unknown_expiry');
ok(
  expiry?.error.valid?.join() === btc.expiries.map((e) => e.summary.code).join() && expiry.error.message.startsWith('leg 1:'),
  `an unlisted expiry is rejected with every listed expiry: ${JSON.stringify(expiry?.error)}`,
);

const twice = resolve([
  { side: 'long', type: 'call', strike: 55000, expiry: '25DEC26', size: 0.1 },
  { side: 'short', type: 'call', strike: 55000, expiry: '25DEC26', size: 0.2 },
]);
ok(failsWith(twice, 'duplicate_leg'), 'two legs on one instrument are rejected');
ok(failsWith(resolve([{ side: 'long', type: 'underlying', size: 1 }]), 'no_option_legs'), 'the underlying alone is rejected');

const covered = resolve([
  { side: 'long', type: 'underlying', size: 1 },
  { side: 'short', type: 'call', strike: 60000, expiry: '25DEC26', size: 1 },
]);
ok(!('ok' in covered) && covered.legs[0].instrument === 'BTC-PERPETUAL' && covered.legs[0].entryPrice === btc.index, 'an underlying leg is held at the index');

ok(cleanName('‮bad​name\n') === 'badname', 'bidi, zero-width and control characters are stripped from the name');
ok(cleanName("<i>`x`</i> a-b_c/d.e,f(g)+h:i&j'k") === "ix/i a-b_c/d.e,f(g)+h:i&j'k", "markup and backticks are stripped; letters, digits and - _ / . , ( ) + : & ' stay");
ok([...cleanName('x'.repeat(100))].length === 40, 'the name is cut to 40 characters');

console.log(`book.check: ${passes} passed, ${failures} failed`);
if (failures) throw new Error(`${failures} check(s) failed`);
