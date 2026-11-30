/** The Bates model's types and its fit-noise threshold. Pure (no fetch, no React) so checks can run under Node; useModel.ts re-exports them. */

export type ModelUnderlying = 'BTC' | 'ETH';

export interface ModelInstrument {
  model_iv?: number;
  /** mark_iv - model_iv, in vol points. */
  iv_residual?: number;
  outside_quotes?: boolean;
  model_delta?: number;
  /** Inside the region the model was fitted on (expiry >= min_days, not a far wing). */
  in_range?: boolean;
}

export interface ModelData {
  underlying: string;
  fitted_at: string;
  duration_ms?: number;
  params?: Record<string, number>;
  rmse_vol_pts?: number;
  n?: number;
  /** Shortest expiry (days) used in the fit. */
  min_days?: number;
  instruments: Record<string, ModelInstrument>;
}

/** Floor (vol points) under the fit-noise threshold: smaller residuals are noise. */
export const FIT_NOISE_FLOOR_VOL_PTS = 1;

/** Per-expiry fit status compares RMSEs with max(1, 2 x the model's own fit RMSE) vol points. */
export function fitNoiseVolPts(rmseVolPts: number | undefined | null): number {
  return Math.max(FIT_NOISE_FLOOR_VOL_PTS, 2 * (typeof rmseVolPts === 'number' && Number.isFinite(rmseVolPts) ? rmseVolPts : 0));
}
