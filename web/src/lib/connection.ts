import type { ConnectionStatus } from '../contexts/WebSocketContext';

/**
 * What the feed is doing, in words a trader would not mistake for a dead book. A socket that drops after data has
 * arrived is a reconnect, and every price on screen is the last one received; say that rather than "Connecting".
 */
export function statusText(status: ConnectionStatus, hasData: boolean): string {
  switch (status) {
    case 'live':
      return 'Live';
    case 'connecting':
      return hasData ? 'Reconnecting · last prices held' : 'Connecting to Deribit feed';
    case 'polling':
      return 'Live via HTTP · 10 s refresh';
    case 'offline':
      return hasData ? 'Feed offline · last prices held' : 'Feed offline';
  }
}

/** Seconds without an update after which the data counts as stale. */
export const STALE_AFTER_S = 30;

/** Background token for the status dot. */
export function statusTone(status: ConnectionStatus, stale: boolean): string {
  if (status === 'live' && !stale) return 'bg-pos';
  return status === 'offline' || stale ? 'bg-neg' : 'bg-warn';
}
