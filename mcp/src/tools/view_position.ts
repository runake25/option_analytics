import { z } from 'zod';
import { isLinearInstrument } from '../../../web/src/position/model';
import { bookFromLegs, builderLink, MAX_LEGS, parseBuilderLink, reportBook, resolveBook, type Book, type BookReport } from '../book';
import { defineTool, dollars, fail, usd, warn, zDetail, zUnderlying, type Outcome, type Warning } from '../contract';
import { bookPayoffChart, PriceStrategyData, summarize, toWire, warningsFor, zLeg, zLegOut } from './price_strategy';

const zViewLeg = zLegOut.extend({
  priced_from: z.enum(['entry', 'ask', 'bid', 'mark', 'index']).describe('entry: the price recorded in the link. Otherwise how the live price was taken.'),
  entry_price_usd: z.number().nullable().describe('Entry price recorded in the link per contract or coin; null when the link carries none.'),
  mark_price_usd: z.number().describe('Live mark per contract, or the index per coin.'),
  close_price_usd: z.number().describe('Live price to close the leg at: the mark with pricing "mark", the bid (long) or ask (short) with "market".'),
  unrealised_pnl_usd: z.number().nullable().describe('side × size × (close price − entry price), before fees; null without an entry price.'),
});

const ViewPositionData = PriceStrategyData.extend({
  source: z.enum(['link', 'legs']),
  entry_prices_recorded: z.boolean().describe('True when the link carries an entry price for every leg, so P&L since entry is defined.'),
  unrealised_pnl_usd: z.number().nullable().describe('Total P&L since entry at the live close prices, before fees; null unless every leg carries an entry price.'),
  legs: z.array(zViewLeg),
});

export const viewPosition = defineTool({
  name: 'view_position',
  title: 'View an existing position',
  description:
    'Reads a position that already exists, given as a Builder share link (the URL from the Options Desk Builder or from price_strategy) or as legs, ' +
    'and returns what price_strategy returns for it (premium, fees, max profit and loss, breakevens, PoP, greeks, payoff, scenarios, per-leg prices, ' +
    "a payoff chart, a Builder link) measured from the link's entry prices. When the link carries an entry price for every leg, it adds the " +
    'unrealised P&L per leg and in total against live prices. pricing defaults to "mark", so the legs are closed at the live marks. ' +
    'Give link, or underlying and legs, not both. A leg whose option has expired or is no longer listed is an error that names it. Simulation only.',
  input: {
    link: z.string().min(1).max(10_000).optional().describe('Builder share URL, a share=... query string, or the bare share payload.'),
    underlying: zUnderlying.optional().describe('Required with legs.'),
    legs: z.array(zLeg).min(1).max(MAX_LEGS).optional().describe('Legs as in price_strategy. Without a link there are no entry prices, so no P&L since entry.'),
    pricing: z.enum(['market', 'mark']).default('mark'),
    name: z.string().max(200).optional().describe('Book name for the Builder link when legs are given; a link keeps its own.'),
    detail: zDetail,
  },
  data: ViewPositionData,
  run(ctx, input): Outcome<z.infer<typeof ViewPositionData>> {
    if ((input.link === undefined) === (input.legs === undefined)) return fail('invalid_input', 'Give either link, or underlying and legs; exactly one.');
    let book: Book | ReturnType<typeof fail>;
    if (input.link !== undefined) {
      const parsed = parseBuilderLink(input.link);
      if ('ok' in parsed) return parsed;
      book = bookFromLegs(ctx.snapshot, parsed.name, parsed.legs, input.pricing);
    } else {
      if (!input.underlying) return fail('invalid_input', 'legs need an underlying.');
      book = resolveBook(ctx.snapshot, { underlying: input.underlying, legs: input.legs ?? [], pricing: input.pricing, name: input.name }, ctx.now);
    }
    if ('ok' in book) return book;
    const report = reportBook(book, ctx.now, input.detail === 'full' ? 201 : 41);
    const fromLink = input.link !== undefined;
    const recorded = fromLink && book.legs.every((l) => l.entryPrice !== undefined);
    const base = toWire(book, report);
    const warnings: Warning[] = warningsFor(book, report);
    if (!recorded) warnings.push(warn('no_entry_prices', fromLink ? 'the link has none for some legs; they are valued at live prices' : undefined));
    const pnl = recorded ? usd(report.value.pnl) : null;
    return {
      ok: true,
      underlying: book.market.underlying,
      summary: `${fromLink ? 'Position from link: ' : ''}${summarize(book, report, true)}${pnlText(report, recorded)}`,
      data: { ...base, source: fromLink ? 'link' : 'legs', entry_prices_recorded: recorded, unrealised_pnl_usd: pnl, legs: viewLegs(book, report, base.legs, recorded) },
      warnings,
      links: { builder: builderLink(book, ctx.site) },
      charts: [bookPayoffChart(book, report)],
    };
  },
});

function pnlText(r: BookReport, recorded: boolean): string {
  if (!recorded) return ' No entry prices, so no P&L since entry.';
  const v = r.value.pnl;
  return ` Unrealised P&L since entry ${v >= 0 ? '+' : ''}${dollars(v)}, before fees, closing at the live ${r.value.active.some((l) => l.fromBook) ? 'bid/ask' : 'mark'}.`;
}

function viewLegs(book: Book, r: BookReport, legs: z.infer<typeof zLegOut>[], recorded: boolean): Array<z.infer<typeof zViewLeg>> {
  return legs.map((leg, i) => {
    const src = book.legs[i];
    const hasEntry = src.entryPrice !== undefined && recorded;
    if (isLinearInstrument(src.instrument)) {
      const lin = r.value.perps.find((l) => l.instrument === src.instrument);
      const px = lin?.price ?? book.market.index;
      return {
        ...leg,
        priced_from: hasEntry ? 'entry' : 'index',
        entry_price_usd: hasEntry ? usd(src.entryPrice ?? px) : null,
        mark_price_usd: usd(px),
        close_price_usd: usd(px),
        unrealised_pnl_usd: hasEntry && lin ? usd(src.side * src.qty * (px - lin.basis)) : null,
      };
    }
    const l = r.value.active.find((x) => x.instrument === src.instrument);
    return {
      ...leg,
      priced_from: hasEntry ? 'entry' : leg.priced_from,
      entry_price_usd: hasEntry ? usd(src.entryPrice ?? 0) : null,
      mark_price_usd: usd(l?.o.mark_price_usd ?? 0),
      close_price_usd: usd(l?.exit ?? 0),
      unrealised_pnl_usd: hasEntry && l ? usd(l.side * l.qty * (l.exit - l.basis)) : null,
    };
  });
}
