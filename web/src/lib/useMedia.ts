import { useCallback, useSyncExternalStore } from 'react';

/** Matches a CSS media query and follows changes. */
export function useMedia(query: string): boolean {
  // A stable subscribe per query: a new function every render would resubscribe each time.
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => false);
}
