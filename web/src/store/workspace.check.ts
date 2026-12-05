/* Audit checks for the persisted workspace store. ESM (top-level await), so bundle with --format=esm. Run:
 *   npx esbuild src/store/workspace.check.ts --bundle --platform=node --format=esm --outfile=/tmp/wscheck.mjs && node /tmp/wscheck.mjs
 * Each test is named after its finding in .audit/findings-webmath.md and fails until the bug is fixed.
 */
import type { OptionData } from '../types';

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

// In-memory localStorage, installed before the store module is evaluated (it reads storage at import time).
const mem = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  },
});

const LEG = { instrument: 'BTC-27NOV26-50000-C', side: 1, qty: 0.5, entryPrice: 1234, entryAt: 1_700_000_000_000 };
// A workspace written by a build that stored it under persist version 2 (a rollback, or a later schema).
mem.set(
  'od.workspace.v1',
  JSON.stringify({
    state: { prefs: { underlying: 'ETH' }, books: [{ id: 'a', name: 'Mine', legs: [LEG], createdAt: 1, updatedAt: 1 }], activeBookId: 'a', watchlist: ['BTC-27NOV26-50000-C'] },
    version: 2,
  }),
);

const { useWorkspace } = await import('./workspace');

test('webmath-19: a workspace stored under another persist version is not thrown away', () => {
  // persist() has version: 1 and no migrate(); any other stored version is discarded and overwritten on the next write,
  // even though sanitizePersisted() could read the same shape.
  const s = useWorkspace.getState();
  expect(s.books.some((b) => b.name === 'Mine'), `books after load: ${JSON.stringify(s.books.map((b) => b.name))}; the user's book "Mine" and ${s.watchlist.length ? '' : 'its watchlist '}were dropped`);
});

test('webmath-20: "Re-price at current quotes" with no quotes loaded keeps each leg\'s recorded entry', () => {
  const ws = useWorkspace.getState();
  ws.replaceLegs([{ ...LEG, side: 1, qty: 1 }]);
  // The feed is still connecting: the live option map is empty, so nothing can be re-priced.
  useWorkspace.getState().repriceEntries(new Map<string, OptionData>(), {});
  const book = useWorkspace.getState().books.find((b) => b.id === useWorkspace.getState().activeBookId)!;
  const leg = book.legs[0];
  expect(leg?.entryPrice === 1234, `entryPrice after re-pricing with no quotes: ${leg?.entryPrice}; the recorded $1,234 basis was erased although nothing was re-priced`);
});

console.log(`workspace.check: ${passed} passed, ${failed} failed`);
if (failed) throw new Error(`${failed} check(s) failed`);
