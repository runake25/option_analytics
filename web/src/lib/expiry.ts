const MONTHS: Record<string, number> = {
  JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11,
};

/** Parses a Deribit expiry code such as "25DEC26" into its 08:00 UTC settlement time. */
export function parseExpiry(code: string): Date | null {
  const m = /^(\d{1,2})([A-Z]{3})(\d{2})$/.exec(code);
  if (!m || !(m[2] in MONTHS)) return null;
  const d = new Date(Date.UTC(2000 + Number(m[3]), MONTHS[m[2]], Number(m[1]), 8));
  // Date.UTC rolls 31FEB26 into March; a code that is not a calendar date is not an expiry.
  return d.getUTCMonth() === MONTHS[m[2]] && d.getUTCDate() === Number(m[1]) ? d : null;
}
