import { z } from 'zod';
import { cdf, lognormal, priceAtSigmas } from '../../../web/src/features/builder/distribution';
import { normCdf } from '../../../web/src/lib/black76';
import { expiryLabel, pct } from '../../../web/src/lib/format';
import { belowProb, isDensitySlice, isExtrapolated, quantile } from '../../../web/src/vol/density';
import { densityChart } from '../chart/charts';
import { defineTool, dollars, expiryRef, fail, iv, prob, toDays, usd, warn, zExpiryInput, zExpiryRef, zIv, zPriceUsd, zUnderlying, type Warning } from '../contract';
import { findExpiry, YEAR_MS, type ExpiryMarket } from '../market';

const DistributionData = z.object({
  ...zExpiryRef,
  days: z.number(),
  forward_usd: z.number(),
  method: z
    .enum(['svi', 'lognormal_atm'])
    .describe('svi: read off the fitted smile, skew included. lognormal_atm: flat ATM vol, only when the expiry has no arbitrage-free fit.'),
  atm_iv: zIv,
  median_usd: z.number(),
  range_1sigma_usd: z.tuple([z.number(), z.number()]).describe('The 15.9% and 84.1% quantiles.'),
  levels: z.array(
    z.object({
      level_usd: z.number(),
      below_prob: z.number(),
      extrapolated: z.boolean().describe('The level lies beyond the quoted strikes, where the smile is extrapolated.'),
    }),
  ),
});

interface Distribution {
  method: 'svi' | 'lognormal_atm';
  below(K: number): number;
  median: number;
  range: [number, number];
  extrapolated(K: number): boolean;
}

function distributionOf(e: ExpiryMarket, now: number): Distribution | null {
  const s = e.slice();
  if (s && isDensitySlice(s)) {
    return {
      method: 'svi',
      below: (K) => belowProb(s, K),
      median: quantile(s, 0.5),
      range: [quantile(s, normCdf(-1)), quantile(s, normCdf(1))],
      extrapolated: (K) => isExtrapolated(s, K),
    };
  }
  const d = lognormal(e.summary.forward, e.summary.atmIv / 100, (e.summary.time - now) / YEAR_MS);
  if (!d) return null;
  const lo = e.rows[0]?.strike ?? 0;
  const hi = e.rows[e.rows.length - 1]?.strike ?? 0;
  return {
    method: 'lognormal_atm',
    below: (K) => cdf(d, K),
    median: priceAtSigmas(d, 0),
    range: [priceAtSigmas(d, -1), priceAtSigmas(d, 1)],
    extrapolated: (K) => K < lo || K > hi,
  };
}

export const getImpliedDistribution = defineTool({
  name: 'get_implied_distribution',
  title: 'Market-implied price distribution',
  description:
    "Risk-neutral probability that the underlying settles below each level at one expiry, plus the implied median and 1σ range, read off that expiry's SVI smile so the skew is included. " +
    'The 1σ range is the 15.9% and 84.1% quantiles. ' +
    "It is the options market's pricing, not a forecast. price_strategy's pop_prob reads this same distribution; its pop_flat_prob is the flat-vol " +
    'lognormal that the Builder page shows today, which can differ by 10 points or more on a skewed smile. ' +
    'Expiry defaults to the reference expiry, the first one at least 7 days out (get_market_snapshot reference_expiry_code).',
  input: {
    underlying: zUnderlying,
    expiry: zExpiryInput.optional(),
    levels: z.array(zPriceUsd.describe('A price level in USD.')).max(20).default([]).describe('Up to 20 price levels in USD.'),
  },
  data: DistributionData,
  run(ctx, input) {
    const m = ctx.snapshot.markets[input.underlying];
    const e = findExpiry(m, input.expiry);
    if ('ok' in e) return e;
    const s = e.summary;
    const dist = distributionOf(e, ctx.now);
    if (!dist) return fail('no_quotes', `No usable implied vol for ${input.underlying} ${s.code}.`);
    const range: [number, number] = [usd(dist.range[0]), usd(dist.range[1])];
    const levels = input.levels.map((K) => ({ level_usd: K, below_prob: prob(dist.below(K)), extrapolated: dist.extrapolated(K) }));
    const warnings: Warning[] = [];
    if (dist.method === 'lognormal_atm') warnings.push(warn('distribution_lognormal_fallback', s.code));
    if (levels.some((l) => l.extrapolated)) warnings.push(warn('level_outside_quoted_strikes'));
    const how = dist.method === 'svi' ? 'from the SVI smile' : 'from a flat lognormal at the ATM IV';
    const shown = levels.slice(0, 4).map((l) => `P(below ${dollars(l.level_usd)}) ${pct(l.below_prob * 100)}`);
    return {
      ok: true,
      underlying: input.underlying,
      summary:
        `${input.underlying} at ${expiryLabel(s.code)} (${toDays(s.time - ctx.now)} days), ${how}: median ${dollars(dist.median)}, ` +
        `1σ range ${dollars(dist.range[0])} to ${dollars(dist.range[1])}.` +
        (shown.length ? ` ${shown.join('; ')}.` : ''),
      data: {
        ...expiryRef(s.code),
        days: toDays(s.time - ctx.now),
        forward_usd: usd(s.forward),
        method: dist.method,
        atm_iv: iv(s.atmIv),
        median_usd: usd(dist.median),
        range_1sigma_usd: range,
        levels,
      },
      warnings,
      charts: [
        densityChart({
          title: `${input.underlying} implied distribution at ${expiryLabel(s.code)} (${how})`,
          below: dist.below,
          forward: s.forward,
          median: dist.median,
          range: dist.range,
          levels: levels.map((l) => ({ level: l.level_usd, below: l.below_prob })),
        }),
      ],
    };
  },
});
