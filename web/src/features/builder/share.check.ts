/* Self-check for share links and leg sanitising. Run:
 *   npx esbuild src/features/builder/share.check.ts --bundle --platform=node --outfile=/tmp/sharecheck.js && node /tmp/sharecheck.js
 */
import { sanitizeLegs } from '../../position/model';
import { decodeSharedBook, encodeSharedBook, encodeSharedBookChecked } from './share';

let failures = 0;
let passes = 0;
function ok(cond: unknown, msg: string): void {
  if (cond) passes++;
  else {
    failures++;
    console.log(`FAIL  ${msg}`);
  }
}

const A = 'BTC-27NOV26-70000-C';
const B = 'ETH-27NOV26-3000-P';
const enc = (legs: unknown[], name = 'x') => btoa(JSON.stringify({ v: 1, name, legs })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const leg = (i: string, s: unknown, q: unknown, e?: unknown) => ({ i, s, q, ...(e !== undefined && { e }) });

// round trip
const rt = decodeSharedBook(encodeSharedBook('Hi', [{ instrument: A, side: 1, qty: 0.5, entryPrice: 1200 }, { instrument: B, side: -1, qty: 2 }]));
ok(rt && rt.legs.length === 2 && rt.legs[0].entryPrice === 1200 && rt.name === 'Hi', 'round trip');

// duplicate instruments reject the link
ok(decodeSharedBook(enc([leg(A, 1, 1), leg(A, -1, 1)])) === null, 'duplicate instrument rejected');
// qty bounds
ok(decodeSharedBook(enc([leg(A, 1, 1e9)])) === null, 'huge qty rejected');
ok(decodeSharedBook(enc([leg(A, 1, 10_000)])) !== null, 'qty at the cap accepted');
ok(decodeSharedBook(enc([leg(A, 1, 0)])) === null, 'zero qty rejected');
ok(decodeSharedBook(enc([leg(A, 1, null)])) === null, 'null qty (NaN on the wire) rejected');
ok(decodeSharedBook(enc([leg(A, 1, '1')])) === null, 'string qty rejected');
// entry prices
ok(decodeSharedBook(enc([leg(A, 1, 1, null)])) === null, 'null entry price rejected');
ok(decodeSharedBook(enc([leg(A, 1, 1, -5)])) === null, 'negative entry price rejected');
ok(decodeSharedBook(enc([leg(A, 1, 1, 0)])) === null, 'zero entry price rejected');
ok(decodeSharedBook(enc([leg(A, 1, 1, 1e12)])) === null, 'absurd entry price rejected');
ok(decodeSharedBook(enc([leg(A, 1, 1, 0.0005)])) !== null, 'tiny positive entry price accepted');
// qty snapped to step
ok(decodeSharedBook(enc([leg(A, 1, 0.04)]))?.legs[0].qty === 0.1, 'BTC qty snaps to 0.1 minimum');
ok(decodeSharedBook(enc([leg(B, 1, 1.4)]))?.legs[0].qty === 1, 'ETH qty snaps to whole contracts');
// bad instrument / side / legs
ok(decodeSharedBook(enc([leg('SOL-1JAN26-5-C', 1, 1)])) === null, 'unknown underlying rejected');
ok(decodeSharedBook(enc([leg(A, 2, 1)])) === null, 'bad side rejected');
ok(decodeSharedBook(enc([])) === null, 'empty rejected');
ok(decodeSharedBook(enc(Array.from({ length: 31 }, (_, k) => leg(`BTC-27NOV26-${70000 + k}-C`, 1, 1)))) === null, '31 legs rejected');

// underlying / perpetual legs
const P = 'BTC-PERPETUAL';
const withPerp = decodeSharedBook(encodeSharedBook('cc', [{ instrument: P, side: 1, qty: 1.25, entryPrice: 64_000 }, { instrument: A, side: -1, qty: 1 }]));
ok(withPerp && withPerp.legs.length === 2 && withPerp.legs[0].instrument === P && withPerp.legs[0].qty === 1.25 && withPerp.legs[0].entryPrice === 64_000, 'underlying leg round trip');
ok(decodeSharedBook(enc([leg(P, 1, 0.2344)]))?.legs[0].qty === 0.234, 'underlying qty snaps to 0.001 coin');
ok(decodeSharedBook(enc([leg('ETH-PERPETUAL', -1, 3)]))?.legs[0].side === -1, 'short ETH underlying accepted');
ok(decodeSharedBook(enc([leg('BTC-PERP', 1, 1)])) === null, 'unknown perp name rejected');
ok(decodeSharedBook(enc([leg('SOL-PERPETUAL', 1, 1)])) === null, 'unknown underlying perp rejected');
ok(decodeSharedBook(enc([leg(P, 1, 0)])) === null, 'zero underlying qty rejected');
ok(decodeSharedBook(enc([leg(P, 1, 1e9)])) === null, 'huge underlying qty rejected');
ok(decodeSharedBook(enc([leg(P, 1, 1), leg(P, -1, 1)])) === null, 'duplicate underlying leg rejected');
ok(decodeSharedBook(enc([leg(P, 1, 1, -1)])) === null, 'negative underlying entry rejected');

// encoder never writes non-finite numbers
const nanLink = decodeSharedBook(encodeSharedBook('n', [{ instrument: A, side: 1, qty: 1, entryPrice: NaN }]));
ok(nanLink && nanLink.legs[0].entryPrice === undefined, 'NaN entry price is omitted on encode');

// truncation reporting
const many = Array.from({ length: 35 }, (_, k) => ({ instrument: `BTC-27NOV26-${70000 + k}-C`, side: 1 as const, qty: 1 }));
ok(encodeSharedBookChecked('m', many).truncated === true, 'truncated reported');
ok(encodeSharedBookChecked('m', many.slice(0, 30)).truncated === false, 'not truncated at 30');
ok(encodeSharedBookChecked('m', many).payload === encodeSharedBook('m', many), 'checked payload matches encodeSharedBook');

// sanitizeLegs
const s = sanitizeLegs([
  { instrument: A, side: 1, qty: 2, entryPrice: 100, entryAt: 5 },
  { instrument: A, side: -1, qty: 9 }, // duplicate: first wins
  { instrument: B, side: 1, qty: Infinity },
  { instrument: B, side: 1, qty: 1e12 },
  { instrument: 'ETH-27NOV26-3500-C', side: 1, qty: 1, entryPrice: NaN, entryAt: NaN },
  { instrument: 'junk', side: 1, qty: 1 },
  { instrument: 'BTC-PERPETUAL', side: 1, qty: 0.5, entryPrice: 64_000 },
  { instrument: 'BTC-PERPETUAL', side: -1, qty: 2 }, // duplicate: first wins
  { instrument: 'XRP-PERPETUAL', side: 1, qty: 1 },
]);
ok(s.length === 4, `sanitizeLegs keeps 4 (got ${s.length})`);
ok(s[3].instrument === 'BTC-PERPETUAL' && s[3].qty === 0.5 && s[3].side === 1 && s[3].entryPrice === 64_000, 'sanitizeLegs keeps the underlying leg');
ok(s[0].side === 1 && s[0].qty === 2, 'duplicate keeps first');
ok(s[1].qty === 10_000, 'huge qty capped');
ok(s[2].entryPrice === undefined && s[2].entryAt === undefined, 'non-finite optional fields dropped');
ok(s.every((l) => Number.isFinite(l.qty)), 'all finite');

console.log(`${passes} passed, ${failures} failed`);
if (failures) throw new Error(`${failures} check(s) failed`);
