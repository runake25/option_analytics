/* Audit checks for number formatting at the edges. Run:
 *   npx esbuild src/lib/format.check.ts --bundle --platform=node --outfile=/tmp/formatcheck.js && node /tmp/formatcheck.js
 * Each test is named after its finding in .audit/findings-webmath.md and fails until the bug is fixed.
 */
import { compactQty, dte, money, moneyCompact, pct } from './format';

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

test('webmath-11: money(NaN) is not reported as "−Unlimited"', () => {
  // money() maps +/-Infinity to Unlimited, but its non-finite branch also catches NaN (NaN > 0 is false).
  const s = money(NaN);
  expect(!/Unlimited/.test(s), `money(NaN) = "${s}"; a missing value is not an unbounded loss`);
});

test('webmath-12: pct(NaN) is a bare dash, not "—%"', () => {
  expect(pct(NaN) === '—', `pct(NaN) = "${pct(NaN)}"; fixed() returns the dash and pct() appends a percent sign to it`);
});

test('webmath-13: compactQty switches to "1K" at the same value it stops being under 1,000', () => {
  // 999.96 rounds to 1,000 at one decimal; every other value of that size prints as "1K".
  expect(compactQty(999.96) === '1K' && compactQty(1000) === '1K', `compactQty(999.96) = "${compactQty(999.96)}", compactQty(1000) = "${compactQty(1000)}"`);
});

test('webmath-14: moneyCompact puts the minus sign before the dollar sign', () => {
  // money() prints "−$1,500"; moneyCompact prints "$-1.5K" (ASCII hyphen after the currency symbol).
  expect(moneyCompact(-1500) === '−$1.5K', `moneyCompact(-1500) = "${moneyCompact(-1500)}"`);
});

test('webmath-15: dte() and moneyCompact() never print "NaN"', () => {
  expect(!/NaN/.test(dte(NaN)), `dte(NaN) = "${dte(NaN)}"`);
  expect(!/NaN/.test(moneyCompact(NaN)), `moneyCompact(NaN) = "${moneyCompact(NaN)}"`);
});

console.log(`format.check: ${passed} passed, ${failed} failed`);
if (failed) throw new Error(`${failed} check(s) failed`);
