/*
 * Clock times are shown in UTC everywhere, the clock Deribit's expiries settle on (08:00 UTC), and in one fixed
 * 24-hour format whatever the browser's locale (a zh-TW browser would otherwise print "上午11:44:26"). Pure.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n: number) => String(n).padStart(2, '0');

/** "04:03" (or "04:03:19" with seconds), no suffix: for axis ticks under a "UTC" label. */
export function utcClock(t: Date | number, seconds = false): string {
  const d = new Date(t);
  return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}${seconds ? `:${p2(d.getUTCSeconds())}` : ''}`;
}

/** "04:03:19 UTC". */
export function utcTime(t: Date | number): string {
  return `${utcClock(t, true)} UTC`;
}

/** "30 Nov", the UTC calendar day. */
export function utcDay(t: Date | number): string {
  const d = new Date(t);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** "30 Nov 04:03 UTC". */
export function utcDateTime(t: Date | number): string {
  return `${utcDay(t)} ${utcClock(t)} UTC`;
}
