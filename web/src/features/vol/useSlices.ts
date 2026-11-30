import { useMemo, useState } from 'react';
import { useLive } from '../../data/hooks';
import type { Underlying } from '../../lib/options';
import { useThrottled } from '../../lib/useThrottled';
import { SliceCache } from '../../vol/smile';

/** SVI slices for one underlying. Refits are throttled to once per 5 s; SliceCache skips unchanged expiries. */
export function useSlices(u: Underlying) {
  const { options } = useLive();
  const slow = useThrottled(options, 5000);
  const [cache] = useState(() => new SliceCache());
  return useMemo(() => ({ slices: cache.build(u, slow), at: Date.now() }), [cache, u, slow]);
}
