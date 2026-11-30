import { useWebSocketContext } from '../contexts/WebSocketContext';
import { useNow } from './useNow';

/** Bid/ask older than this (seconds) is flagged as delayed; the server refreshes books every ~10 s. */
export const BOOK_STALE_S = 25;

/** Seconds since any bid or ask last changed, or null before the first data. */
export function useBookAge(): number | null {
  const { lastBookAt } = useWebSocketContext();
  const now = useNow();
  return lastBookAt === null ? null : Math.max(0, Math.round((now - lastBookAt) / 1000));
}
