import { z } from 'zod';
import { expectedMove } from '../../../web/src/features/chain/expiryStats';
import { NEAR_DEFAULT, NEAR_SIGMAS, nearTheMoney, strikesWithin } from '../../../web/src/features/chain/shared';
import { expiryLabel, pct } from '../../../web/src/lib/format';
import { askUsd, bidUsd, isFloorQuote, shownIv, type ChainRow } from '../../../web/src/lib/options';
import type { OptionData } from '../../../web/src/types';
import { contracts, defineTool, dollars, expiryRef, iv, round, toDays, usd, zDetail, zExpiryInput, zExpiryRef, zIv, zPriceUsd, zUnderlying } from '../contract';
import { findExpiry, YEAR_MS } from '../market';

const CHAIN_COLUMNS = [
  'strike',
  'call_bid_usd',
  'call_ask_usd',
  'call_mark_iv',
  'call_delta',
  'call_oi_contracts',
  'put_bid_usd',
  'put_ask_usd',
  'put_mark_iv',
  'put_delta',
  'put_oi_contracts',
] as const;


const ChainData = z.object({
  ...zExpiryRef,
  days: z.number(),
  forward_usd: z.number(),
  atm_iv: zIv,
  window: z.object({
    kind: z.enum(['near_atm', 'range', 'all']),
    min_strike: z.number().nullable(),
    max_strike: z.number().nullable(),
  }),
  columns: z.array(z.enum(CHAIN_COLUMNS)),
  rows: z.array(z.array(z.number().nullable())).describe('One array per strike in `columns` order. null: no bid or ask, a floor quote, or no contract on that side.'),
  floor_quotes: z.array(z.string()).describe('Instruments in `rows` whose mark is the venue floor value, not a market; their IV prints null.'),
});

const side = (o: OptionData | undefined): Array<number | null> => {
  if (!o) return [null, null, null, null, null];
  const bid = bidUsd(o);
  const ask = askUsd(o);
  return [bid === null ? null : usd(bid), ask === null ? null : usd(ask), iv(shownIv(o)), round(o.delta, 4), contracts(o.open_interest)];
};

export const getChain = defineTool({
  name: 'get_chain',
  title: 'Option chain for one expiry',
  description:
    'Strike ladder for one expiry: call and put bid and ask in USD, mark IV (decimal), delta and open interest. ' +
    `Default rows are the strikes within ±${NEAR_SIGMAS}σ of the forward, as in the Options Desk Markets page "Near ATM" view; ` +
    'strike_min and strike_max pick a range instead, and detail "full" returns every strike. Expiry defaults to the reference ' +
    'expiry, the first one at least 7 days out (get_market_snapshot reference_expiry_code).',
  input: {
    underlying: zUnderlying,
    expiry: zExpiryInput.optional(),
    strike_min: zPriceUsd.optional().describe('Lowest strike to include, in USD.'),
    strike_max: zPriceUsd.optional().describe('Highest strike to include, in USD.'),
    detail: zDetail,
  },
  data: ChainData,
  run(ctx, input) {
    const m = ctx.snapshot.markets[input.underlying];
    const e = findExpiry(m, input.expiry);
    if ('ok' in e) return e;
    const s = e.summary;
    const move = expectedMove(s.forward, s.atmIv, (s.time - ctx.now) / YEAR_MS);
    const ranged = input.strike_min !== undefined || input.strike_max !== undefined;
    let rows: ChainRow[];
    let kind: 'near_atm' | 'range' | 'all';
    if (ranged) {
      const lo = input.strike_min ?? 0;
      const hi = input.strike_max ?? Infinity;
      rows = e.rows.filter((r) => r.strike >= lo && r.strike <= hi);
      kind = 'range';
    } else if (input.detail === 'full') {
      rows = e.rows;
      kind = 'all';
    } else {
      rows = move ? strikesWithin(e.rows, s.forward, NEAR_SIGMAS * move.usd) : nearTheMoney(e.rows, s.forward, NEAR_DEFAULT);
      kind = 'near_atm';
    }
    const first = rows[0]?.strike ?? null;
    const last = rows[rows.length - 1]?.strike ?? null;
    const floors = rows.flatMap((r) => [r.call, r.put]).filter((o): o is OptionData => o !== undefined && isFloorQuote(o));
    const scope = kind === 'near_atm' ? `within ±${NEAR_SIGMAS}σ of the forward` : kind === 'range' ? 'in the range asked for' : 'listed';
    const span = first === null || last === null ? '' : ` (${dollars(first)} to ${dollars(last)})`;
    const head = `${input.underlying} ${expiryLabel(s.code)} (${toDays(s.time - ctx.now)} days): forward ${dollars(s.forward)}${s.atmIv > 0 ? `, ATM IV ${pct(s.atmIv)}` : ''}.`;
    return {
      ok: true,
      underlying: input.underlying,
      summary: rows.length
        ? `${head} ${rows.length} strikes ${scope}${span}.`
        : `${head} No strikes ${scope}; listed strikes run from ${dollars(e.rows[0]?.strike ?? 0)} to ${dollars(e.rows[e.rows.length - 1]?.strike ?? 0)}.`,
      data: {
        ...expiryRef(s.code),
        days: toDays(s.time - ctx.now),
        forward_usd: usd(s.forward),
        atm_iv: iv(s.atmIv),
        window: { kind, min_strike: first, max_strike: last },
        columns: [...CHAIN_COLUMNS],
        rows: rows.map((r) => [r.strike, ...side(r.call), ...side(r.put)]),
        floor_quotes: floors.map((o) => o.instrument_name),
      },
      warnings: [],
    };
  },
});
