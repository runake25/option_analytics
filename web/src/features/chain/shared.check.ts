/* Audit checks for the Markets chain helpers (volume text, expiry dates, near-the-money window). Run:
 *   npx esbuild src/features/chain/shared.check.ts --bundle --platform=node --outfile=/tmp/sharedcheck.js && node /tmp/sharedcheck.js
 * Each test is named after its finding in .audit/findings-webmath.md and fails until the bug is fixed.
 */
import type { ChainRow } from '../../lib/options';
import { expiryDate, nearTheMoney, volumeText } from './shared';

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

test('webmath-16: volumeText rounds up into "K" at the 1,000 boundary', () => {
  // Contract: "one decimal on every K or M". 999.6 rounds to 1,000 and must read "$1.0K", not "$1000".
  expect(volumeText(999.6) === '$1.0K', `volumeText(999.6) = "${volumeText(999.6)}" (999.4 = "${volumeText(999.4)}", 1000 = "${volumeText(1000)}")`);
});

test('webmath-17: expiryDate spells September like the rest of the app ("Sep")', () => {
  // format.expiryLabel prints "25 Sep"; en-GB short month for September is "Sept" in current ICU, so the contract page says "25 Sept 2026".
  expect(expiryDate('25SEP26') === '25 Sep 2026', `expiryDate("25SEP26") = "${expiryDate('25SEP26')}"`);
});

test('webmath-18: an even-sized near-the-money window puts the extra row above the forward', () => {
  // shared.ts: "an even count puts the extra row above the forward".
  const rows: ChainRow[] = [80, 90, 100, 110, 120, 130].map((strike) => ({ strike }));
  const w = nearTheMoney(rows, 100, 10, 4).map((r) => r.strike);
  const below = w.filter((k) => k < 100).length;
  const above = w.filter((k) => k > 100).length;
  expect(above >= below, `window ${JSON.stringify(w)} around forward 100 has ${below} strikes below and ${above} above`);
});

console.log(`shared.check: ${passed} passed, ${failed} failed`);
if (failed) throw new Error(`${failed} check(s) failed`);
