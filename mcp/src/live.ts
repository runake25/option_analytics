import { expiryTime, frontExpiry } from '../../web/src/lib/options';
import type { Snapshot, UnderlyingMarket } from './market';

/**
 * The read as it stands at `now`. A read can be served for minutes after it was taken, so an expiry whose 08:00 UTC
 * settlement has passed since is dropped: it is not listed, and a leg on it is an unknown expiry.
 */
export function liveSnapshot(s: Snapshot, now: number): Snapshot {
  const markets = { ...s.markets };
  let changed = false;
  for (const u of Object.keys(markets) as Array<keyof typeof markets>) {
    const m = markets[u];
    if (m.expiries.every((e) => e.summary.time > now)) continue;
    changed = true;
    const expiries = m.expiries.filter((e) => e.summary.time > now);
    const byExpiry = new Map(expiries.map((e) => [e.summary.code, e]));
    const options = m.options.filter((o) => expiryTime(o.expiration) > now);
    const reference = frontExpiry(
      expiries.map((e) => e.summary),
      s.fetchedAt,
    );
    const live: UnderlyingMarket = {
      ...m,
      options,
      byName: new Map(options.map((o) => [o.instrument_name, o])),
      expiries,
      byExpiry,
      reference: reference ? (byExpiry.get(reference) ?? null) : null,
      slices: () => m.slices().filter((sl) => byExpiry.has(sl.expiry)),
    };
    markets[u] = live;
  }
  return changed ? { ...s, markets } : s;
}
