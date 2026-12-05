import { z } from 'zod';
import { SCENARIO_MOVES, SCENARIO_SHIFTS } from '../../../web/src/features/builder/logic';
import { deltaText, expiryLabel, int, pct } from '../../../web/src/lib/format';
import { isFloorQuote, shownIv } from '../../../web/src/lib/options';
import { bound, defineTool, dollars, expiryRef, iv, prob, round, sig4, usd, warn, zBound, zDetail, zExpiryInput, zExpiryRef, zIv, zPriceUsd, zUnderlying, type Warning } from '../contract';
import { payoffChart, type Chart } from '../chart/charts';
import { builderLink, describeLegs, MAX_LEGS, MAX_SIZE, reportBook, resolveBook, type Book, type BookReport, type OptionLegSpec } from '../book';

const zSide = z.enum(['long', 'short']);
const zOptionLeg = z
  .strictObject({
    side: zSide,
    type: z.enum(['call', 'put']),
    strike: zPriceUsd.optional().describe('Strike in USD, as listed (see get_chain). Give strike or delta, not both.'),
    delta: z
      .number()
      .gt(-1)
      .lt(1)
      .optional()
      .describe(
        'Signed mark delta to pick the strike by: a call in (0, 1), a put in (-1, 0), so -0.16 is the 16-delta put. The listed strike ' +
          'whose mark delta is nearest is used, floor quotes skipped. Give strike or delta, not both.',
      ),
    expiry: zExpiryInput,
    size: z.number().positive().max(MAX_SIZE).describe('Contracts: BTC in steps of 0.1, ETH in steps of 1.'),
  })
  .transform(({ strike, delta, ...leg }, ctx): OptionLegSpec => {
    if (strike !== undefined && delta === undefined) return { ...leg, strike };
    if (delta !== undefined && strike === undefined) {
      if (leg.type === 'call' ? delta > 0 : delta < 0) return { ...leg, delta };
      ctx.issues.push({ code: 'custom', input: delta, path: ['delta'], message: 'A call delta is in (0, 1) and a put delta in (-1, 0).' });
      return z.NEVER;
    }
    ctx.issues.push({ code: 'custom', input: { strike, delta }, message: 'Give exactly one of strike or delta.' });
    return z.NEVER;
  });
const zLeg = z.discriminatedUnion('type', [
  zOptionLeg,
  z.strictObject({
    side: zSide,
    type: z.literal('underlying'),
    size: z.number().positive().max(MAX_SIZE).describe('Coins of the underlying, bought (long) or sold (short) at the index, in steps of 0.001.'),
  }),
]);

const zLegOut = z.object({
  instrument: z.string(),
  side: zSide,
  type: z.enum(['call', 'put', 'underlying']),
  strike: z.number().nullable(),
  expiry: z.string().nullable(),
  expiry_code: z.string().nullable(),
  size: z.number(),
  price_usd: z.number().describe('Simulated entry price per contract or coin.'),
  priced_from: z.enum(['ask', 'bid', 'mark', 'index']),
  mark_iv: zIv,
  delta: z.number().describe('Mark delta per contract or coin.'),
  target_delta: z.number().nullable().describe('The signed mark delta asked for when the strike was picked by delta; null when the strike was given.'),
  fee_usd: z.number(),
});

export const PriceStrategyData = z.object({
  name: z.string(),
  pricing: z.enum(['market', 'mark']),
  net_premium_usd: z.number().describe('Credit positive, debit negative, at the entry prices, before fees.'),
  fees_usd: z.number().describe('Estimated Deribit opening fees.'),
  max_profit_usd: zBound.describe('Best P&L at the first expiry across all spot prices, net of fees.'),
  max_loss_usd: zBound.describe('Worst P&L at the first expiry across all spot prices, net of fees: negative for a loss.'),
  breakevens_usd: z.array(z.number()),
  pop_prob: z
    .number()
    .nullable()
    .describe("Risk-neutral probability of a profit at the first expiry, read off that expiry's SVI smile so the skew is included; the flat value when pop_method is flat_lognormal."),
  pop_method: z.enum(['svi', 'flat_lognormal']).describe('flat_lognormal only when the first expiry has no arbitrage-free SVI fit.'),
  pop_flat_prob: z
    .number()
    .nullable()
    .describe('The same under a flat lognormal at the IV of the first-expiry leg nearest the money: the PoP the Builder page shows today.'),
  measured_at: z.object(zExpiryRef).describe('The first expiry, where max profit and loss, breakevens and PoP are measured.'),
  greeks: z.object({
    delta_coins: z.number(),
    delta_usd: z.number(),
    gamma_per_usd: z.number().describe('Change in delta_coins per $1 move in spot.'),
    vega_usd: z.number().describe('P&L per vol point of IV.'),
    theta_usd: z.number().describe('P&L per day.'),
  }),
  payoff: z.object({
    spot_usd: z.array(z.number()),
    expiry_pnl_usd: z.array(z.number()).describe('P&L at the first expiry, net of fees.'),
    today_pnl_usd: z.array(z.number()).describe('P&L now at each spot, net of fees.'),
  }),
  scenarios: z.object({
    spot_moves_pct: z.array(z.number()),
    iv_shifts_vol_pts: z.array(z.number()),
    pnl_usd: z.array(z.array(z.number())).describe('Rows by spot move, columns by IV shift, valued now, net of fees.'),
  }),
  legs: z.array(zLegOut),
});
export type Data = z.infer<typeof PriceStrategyData>;
export const zLegOutShape = zLegOut;
export { zLeg };

export const priceStrategy = defineTool({
  name: 'price_strategy',
  title: 'Price a simulated option strategy',
  description:
    'Prices 1 to 8 legs on one underlying against the live Deribit book with the code behind the Options Desk Builder: net premium, ' +
    'estimated fees, max profit and loss, breakevens and PoP at the first expiry, net greeks, a payoff curve (41 points, ' +
    '201 with detail "full"), a 9 spot × 5 IV scenario grid, per-leg prices, and a Builder link that opens the same book. ' +
    'pricing "market" buys at the ask and sells at the bid; "mark" uses mark prices. An option leg names its strike, or a ' +
    'signed delta to pick the listed strike by. An "underlying" leg is the underlying bought (long) or sold (short) at the ' +
    "Deribit index with the perpetual's taker fee, which is how the Builder values it: for covered calls, collars and " +
    'protective puts; the summary then quotes the option premium apart from the coins. pop_prob reads the first ' +
    "expiry's SVI smile, skew included (get_implied_distribution has the same distribution); pop_flat_prob is the " +
    'flat-vol lognormal the Builder page shows today. Simulation only: nothing is sent to an exchange.',
  input: {
    underlying: zUnderlying,
    legs: z.array(zLeg).min(1).max(MAX_LEGS),
    pricing: z.enum(['market', 'mark']).default('market'),
    name: z.string().max(200).optional().describe('Book name for the Builder link; cut to 40 plain characters.'),
    detail: zDetail,
  },
  data: PriceStrategyData,
  run(ctx, input) {
    const book = resolveBook(ctx.snapshot, input, ctx.now);
    if ('ok' in book) return book;
    const report = reportBook(book, ctx.now, input.detail === 'full' ? 201 : 41);
    return {
      ok: true,
      underlying: input.underlying,
      summary: summarize(book, report, input.name !== undefined),
      data: toWire(book, report),
      warnings: warningsFor(book, report),
      links: { builder: builderLink(book, ctx.site) },
      charts: [bookPayoffChart(book, report)],
    };
  },
});

export function bookPayoffChart(book: Book, r: BookReport): Chart {
  const { maxProfit, maxLoss, breakevens } = r.analysis;
  return payoffChart({
    title: `${book.name} at ${expiryLabel(r.measuredAt)}`,
    legs: describeLegs(book),
    spot: r.value.spot,
    xs: r.chart.xs,
    expiry: r.chart.expiry,
    today: r.chart.today,
    breakevens,
    maxProfit,
    maxLoss,
    expiryLabel: expiryLabel(r.measuredAt),
    popText: r.pop.prob === null ? null : `PoP ${pct(r.pop.prob * 100, 0)} (${r.pop.method === 'svi' ? 'skew-aware' : 'flat vol'})`,
  });
}

export function summarize(book: Book, r: BookReport, named: boolean): string {
  const legs = describeLegs(book);
  const premium = -r.value.netCost;
  const { maxProfit, maxLoss, breakevens, multiExpiry } = r.analysis;
  const { prob: pop, method } = r.pop;
  const be = breakevens.length ? `breakeven${breakevens.length > 1 ? 's' : ''} ${breakevens.map(dollars).join(' and ')}` : 'no breakeven';
  const coins = r.value.perps[0];
  const premiumText = `${coins ? 'option ' : ''}${premium >= 0 ? 'credit' : 'debit'} ${dollars(Math.abs(premium))}`;
  const coinsText = coins
    ? `; ${coins.qty} ${book.market.underlying} ${coins.side === 1 ? 'held' : 'short'}, valued at index ${dollars(coins.basis)} (perp taker fee included);`
    : ',';
  const picks = r.value.active
    .flatMap((l) => {
      const target = book.deltaTargets.get(l.instrument);
      return target === undefined ? [] : [`${+(Math.abs(target) * 100).toFixed(1)}Δ ${l.o.option_type} → ${int(l.o.strike)} (Δ ${deltaText(l.o.delta)})`];
    })
    .join(', ');
  return (
    `${named ? `${book.name} (${legs})` : legs}: ${premiumText}${coinsText} fees ${dollars(r.value.fees)}, ` +
    `max profit ${dollars(maxProfit)}, max loss ${dollars(maxLoss)}, ${be}` +
    (pop === null ? '' : `, PoP (${method === 'svi' ? 'skew-aware' : 'flat vol'}) ${pct(pop * 100, 0)}`) +
    (multiExpiry ? `, measured at ${expiryLabel(r.measuredAt)}` : '') +
    '.' +
    (picks ? ` Strikes by delta: ${picks}.` : '')
  );
}

export function toWire(book: Book, r: BookReport): Data {
  const { value, analysis } = r;
  const legs = book.legs.map((leg): Data['legs'][number] => {
    const side = leg.side === 1 ? 'long' : 'short';
    const o = value.active.find((l) => l.instrument === leg.instrument);
    if (!o) {
      const lin = value.perps.find((l) => l.instrument === leg.instrument);
      const price = lin?.basis ?? book.market.index;
      return {
        instrument: leg.instrument,
        side,
        type: 'underlying',
        strike: null,
        expiry: null,
        expiry_code: null,
        size: leg.qty,
        price_usd: usd(price),
        priced_from: 'index',
        mark_iv: null,
        delta: 1,
        target_delta: null,
        fee_usd: usd(lin?.fee ?? 0),
      };
    }
    const pricedFrom = book.mode === 'mark' || !o.fromBook ? 'mark' : leg.side === 1 ? 'ask' : 'bid';
    return {
      instrument: o.instrument,
      side,
      type: o.o.option_type === 'call' ? 'call' : 'put',
      strike: o.o.strike,
      ...expiryRef(o.o.expiration),
      size: o.qty,
      price_usd: usd(o.basis),
      priced_from: pricedFrom,
      mark_iv: iv(shownIv(o.o)),
      delta: round(o.o.delta, 4),
      target_delta: book.deltaTargets.get(o.instrument) ?? null,
      fee_usd: usd(o.fee),
    };
  });
  return {
    name: book.name,
    pricing: book.mode,
    net_premium_usd: usd(-value.netCost),
    fees_usd: usd(value.fees),
    max_profit_usd: bound(analysis.maxProfit),
    max_loss_usd: bound(analysis.maxLoss),
    breakevens_usd: analysis.breakevens.map(usd),
    pop_prob: r.pop.prob === null ? null : prob(r.pop.prob),
    pop_method: r.pop.method,
    pop_flat_prob: analysis.pop === null ? null : prob(analysis.pop),
    measured_at: expiryRef(r.measuredAt),
    greeks: {
      delta_coins: round(value.greeks.delta, 4),
      delta_usd: usd(value.greeks.deltaUsd),
      gamma_per_usd: sig4(value.greeks.gamma),
      vega_usd: usd(value.greeks.vega),
      theta_usd: usd(value.greeks.theta),
    },
    payoff: { spot_usd: r.payoff.xs.map(usd), expiry_pnl_usd: r.payoff.expiry.map(usd), today_pnl_usd: r.payoff.today.map(usd) },
    scenarios: {
      spot_moves_pct: SCENARIO_MOVES.map((mv) => round(mv * 100, 2)),
      iv_shifts_vol_pts: [...SCENARIO_SHIFTS],
      pnl_usd: r.scenario.map((row) => row.map(usd)),
    },
    legs,
  };
}

export function warningsFor(book: Book, r: BookReport): Warning[] {
  const out: Warning[] = [];
  for (const l of r.value.active) {
    if (book.mode === 'market' && !l.fromBook) out.push(warn('leg_priced_at_mark', l.instrument));
    if (isFloorQuote(l.o)) out.push(warn('floor_quote', l.instrument));
  }
  if (r.analysis.multiExpiry) out.push(warn('multi_expiry_measured_at_first', r.measuredAt));
  if (r.pop.method === 'flat_lognormal') out.push(warn('distribution_lognormal_fallback', r.measuredAt));
  return out;
}
