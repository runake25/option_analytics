import { useEffect, useRef, useState } from 'react';

/** A placeholder that should not use up the throttle window: no data yet. */
function isEmpty(x: unknown): boolean {
  return x == null || x === 0 || (Array.isArray(x) && x.length === 0);
}

/**
 * Follows `value` but updates at most once per `ms` (trailing edge), so heavy work runs on a slower clock than the feed.
 * While the held value is still empty (no data yet), the first real value passes straight through, so pages that mount
 * before the first snapshot don't sit on "no data" for a whole window.
 */
export function useThrottled<T>(value: T, ms: number, enabled = true): T {
  const [v, setV] = useState(value);
  const last = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!enabled) return;
    const wait = isEmpty(v) ? 0 : Math.max(0, last.current + ms - Date.now());
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (!isEmpty(value)) last.current = Date.now();
      setV(value);
    }, wait);
    return () => window.clearTimeout(timer.current);
    // `v` is read only to decide whether we are still waiting for the first real value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, ms, enabled]);
  return enabled ? v : value;
}
