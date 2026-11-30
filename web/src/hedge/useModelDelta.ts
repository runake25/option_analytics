import { useMemo } from 'react';
import { useModel } from '../lib/useModel';

/**
 * Calibrated model deltas from the backend, keyed by instrument name. Thin wrapper over the shared
 * model hook; `enabled` false skips fetching.
 */
export function useModelDelta(underlying: string, enabled: boolean): Map<string, number> | undefined {
  const { data } = useModel(enabled ? underlying : null);
  return useMemo(() => {
    if (!data || data.underlying !== underlying) return undefined;
    const map = new Map<string, number>();
    for (const [name, v] of Object.entries(data.instruments)) {
      if (typeof v?.model_delta === 'number' && Number.isFinite(v.model_delta)) map.set(name, v.model_delta);
    }
    return map.size ? map : undefined;
  }, [data, underlying]);
}
