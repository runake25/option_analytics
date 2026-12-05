import { z } from 'zod';
import { atBound, buildGrid, orderedParams, RATIO_COLS } from '../../../web/src/features/vol/logic';
import { expiryLabel, pct, signed } from '../../../web/src/lib/format';
import { smileChart } from '../chart/charts';
import { defineTool, expiryRef, iv, ivDiff, round, toDays, usd, volPts, warn, zDetail, zExpiryRef, zIv, zUnderlying, type Warning } from '../contract';

const VolSurfaceData = z.object({
  expiries: z.array(
    z.object({
      ...zExpiryRef,
      days: z.number(),
      forward_usd: z.number(),
      svi: z
        .object({
          atm_iv: zIv,
          rr25_iv: zIv,
          bf25_iv: zIv,
          rmse_vol_pts: z.number(),
          butterfly_arb: z.boolean().describe('True when the fitted smile implies a negative density near the quoted strikes.'),
        })
        .nullable()
        .describe('The SVI fit, as on the Options Desk Volatility page. Named apart from get_market_snapshot, whose ATM IV, RR and fly come from quoted mark IVs. null: too few quotes or under 6 hours to expiry.'),
    }),
  ),
  grid: z.object({
    moneyness_ratio: z.array(z.number()).describe('Strike over forward: the Volatility page heatmap columns.'),
    rows: z
      .array(z.object({ expiry_code: z.string(), svi_iv: z.array(zIv) }))
      .describe('SVI IV per column. With detail "summary", null where the smile extrapolates beyond the quoted strikes.'),
  }),
  bates: z
    .object({
      fitted_at: z.string(),
      rmse_vol_pts: z.number().nullable(),
      n: z.number().nullable().describe('Quotes fitted.'),
      min_days: z.number().nullable().describe('Shortest expiry in the fit.'),
      params: z.array(
        z.object({
          name: z.string(),
          value: z.number(),
          at_bound: z.enum(['lower', 'upper']).nullable().describe('Pinned at a calibration bound: a limit, not an estimate.'),
        }),
      ),
    })
    .nullable()
    .describe('The Bates (stochastic vol with jumps) fit from the Options Desk backend; null before its first calibration.'),
});

export const getVolSurface = defineTool({
  name: 'get_vol_surface',
  title: 'Implied volatility surface',
  description:
    'Per expiry, the SVI smile fit (ATM IV, 25-delta risk reversal and butterfly, fit RMSE, butterfly-arbitrage flag); an IV grid ' +
    'by expiry and moneyness (0.6 to 1.4 × forward); and the Bates model fit with each parameter flagged when it is pinned at a ' +
    'calibration bound. The summary quotes the reference expiry, the first one at least 7 days out (get_market_snapshot ' +
    'reference_expiry_code). Vols are decimals; fit errors are in vol points.',
  input: { underlying: zUnderlying, detail: zDetail },
  data: VolSurfaceData,
  run(ctx, { underlying, detail }) {
    const m = ctx.snapshot.markets[underlying];
    const warnings: Warning[] = [];
    const expiries = m.expiries.map((e) => {
      const s = e.slice();
      const fit = s?.fit ?? null;
      if (!s || !fit) warnings.push(warn('svi_fit_missing', e.summary.code));
      else if (!s.arb?.ok) warnings.push(warn('svi_butterfly_arb', e.summary.code));
      return {
        ...expiryRef(e.summary.code),
        days: toDays(e.summary.time - ctx.now),
        forward_usd: usd(e.summary.forward),
        svi:
          s && fit
            ? { atm_iv: iv(s.atmIv), rr25_iv: ivDiff(s.rr25), bf25_iv: ivDiff(s.bf25), rmse_vol_pts: volPts(fit.rmseVolPts), butterfly_arb: !s.arb?.ok }
            : null,
      };
    });

    const grid = buildGrid(m.slices(), 'moneyness');
    const rows = grid.rows.map((r) => ({
      expiry_code: r.slice.expiry,
      svi_iv: r.cells.map((c) => (c.extrap && detail !== 'full' ? null : iv(c.iv))),
    }));

    const params = orderedParams(m.bates).map(([name, value]) => ({ name, value: Number(value.toPrecision(6)), at_bound: atBound(name, value) }));
    const pinned = params.filter((p) => p.at_bound !== null).map((p) => p.name);
    for (const name of pinned) warnings.push(warn('fit_param_at_bound', name));
    if (!m.bates) warnings.push(warn('bates_unavailable'));

    const fitted = expiries.filter((e) => e.svi);
    const ref = expiries.find((e) => e.expiry_code === m.reference?.summary.code)?.svi;
    const rmse = fitted.map((e) => e.svi?.rmse_vol_pts ?? 0);
    const arb = fitted.filter((e) => e.svi?.butterfly_arb).map((e) => e.expiry_code);
    const parts = [
      `${underlying} surface: SVI fitted on ${fitted.length} of ${expiries.length} expiries` +
        (rmse.length ? ` (RMSE ${Math.min(...rmse)} to ${Math.max(...rmse)} vol pts)` : '') +
        (arb.length ? `, butterfly arbitrage on ${arb.join(', ')}.` : ', no butterfly arbitrage.'),
      ref?.atm_iv != null && m.reference
        ? `Reference expiry ${expiryLabel(m.reference.summary.code)} (first ≥ 7 days): ATM ${pct(ref.atm_iv * 100)}` +
          (ref.rr25_iv !== null ? `, 25Δ RR ${signed(ref.rr25_iv * 100, 1)} vol pts` : '') +
          (ref.bf25_iv !== null ? `, fly ${signed(ref.bf25_iv * 100, 1)} vol pts` : '') +
          '.'
        : '',
      m.bates
        ? `Bates fit RMSE ${m.bates.rmse_vol_pts?.toFixed(2) ?? 'n/a'} vol pts over ${m.bates.n ?? 'n/a'} quotes` +
          (pinned.length ? `; pinned at a bound: ${pinned.join(', ')}.` : '; no parameter at a bound.')
        : 'No Bates fit yet.',
    ];
    const chart = smileChart(underlying, m.slices(), expiryLabel);
    return {
      ok: true,
      underlying,
      charts: chart ? [chart] : undefined,
      summary: parts.filter(Boolean).join(' '),
      data: {
        expiries,
        grid: { moneyness_ratio: RATIO_COLS.map((r) => round(r, 4)), rows },
        bates: m.bates
          ? {
              fitted_at: m.bates.fitted_at,
              rmse_vol_pts: m.bates.rmse_vol_pts === undefined ? null : volPts(m.bates.rmse_vol_pts),
              n: m.bates.n ?? null,
              min_days: m.bates.min_days ?? null,
              params,
            }
          : null,
      },
      warnings,
    };
  },
});
