import { z } from 'zod';
import { butterfly25, expectedMove, putCallOiRatio, riskReversal25 } from '../../../web/src/features/chain/expiryStats';
import { expiryLabel, pct, signed } from '../../../web/src/lib/format';
import { contracts, defineTool, dollars, expiryRef, fail, iv, ivDiff, ratio, toDays, usd, warn, zExpiryRef, zIv, zUnderlying } from '../contract';
import { YEAR_MS } from '../market';

const MarketSnapshotData = z.object({
  reference_expiry_code: z
    .string()
    .describe('The reference expiry: the first one at least 7 days out. The summary quotes it, and get_chain and get_implied_distribution default to it.'),
  expiries: z.array(
    z.object({
      ...zExpiryRef,
      days: z.number().describe('Days to the 08:00 UTC settlement.'),
      forward_usd: z.number(),
      atm_iv: zIv.describe('Mark IV of the strike nearest the forward, as on the Options Desk Markets page.'),
      move_1sigma_usd: z.number().nullable().describe('forward × ATM IV × √T: the ATM-implied one-standard-deviation move to expiry.'),
      rr25_mark_iv: zIv.describe('25-delta call IV minus 25-delta put IV, interpolated from quoted mark IVs. get_vol_surface has the SVI-fitted one.'),
      bf25_mark_iv: zIv.describe('Mean of the 25-delta call and put IVs minus ATM IV, from quoted mark IVs.'),
      oi_contracts: z.number(),
      put_call_oi_ratio: z.number().nullable(),
      volume_usd: z.number().describe('Premium traded in the last 24 hours.'),
    }),
  ),
});

export const getMarketSnapshot = defineTool({
  name: 'get_market_snapshot',
  title: 'Market snapshot by expiry',
  description:
    'Deribit index and, per listed expiry: forward, ATM implied vol, 1σ expected move, 25-delta risk reversal and butterfly ' +
    '(rr25_mark_iv and bf25_mark_iv, from quoted mark IVs as on the Options Desk Markets page), open interest, put/call open ' +
    'interest and 24h volume. The summary quotes the reference expiry, the first one at least 7 days out ' +
    '(reference_expiry_code), which get_chain and get_implied_distribution default to. Vols are decimals (0.455 = 45.5%).',
  input: { underlying: zUnderlying },
  data: MarketSnapshotData,
  run(ctx, { underlying }) {
    const m = ctx.snapshot.markets[underlying];
    if (!m.reference) return fail('no_quotes', `No ${underlying} options in this read.`);
    const expiries = m.expiries.map(({ summary: e, rows }) => {
      const move = expectedMove(e.forward, e.atmIv, (e.time - ctx.now) / YEAR_MS);
      const pcr = putCallOiRatio(rows);
      return {
        ...expiryRef(e.code),
        days: toDays(e.time - ctx.now),
        forward_usd: usd(e.forward),
        atm_iv: iv(e.atmIv),
        move_1sigma_usd: move ? usd(move.usd) : null,
        rr25_mark_iv: ivDiff(riskReversal25(rows)),
        bf25_mark_iv: ivDiff(butterfly25(rows, e.atmIv)),
        oi_contracts: contracts(e.openInterest),
        put_call_oi_ratio: pcr === null ? null : ratio(pcr),
        volume_usd: usd(e.volumeUsd),
      };
    });
    const r = m.reference.summary;
    const ref = expiries.find((e) => e.expiry_code === r.code);
    const facts = [
      `${toDays(r.time - ctx.now)} days`,
      `forward ${dollars(r.forward)}`,
      ref?.atm_iv != null && `ATM IV ${pct(ref.atm_iv * 100)}`,
      ref?.move_1sigma_usd != null && `1σ move ±${dollars(ref.move_1sigma_usd)}`,
      ref?.rr25_mark_iv != null && `25Δ risk reversal ${signed(ref.rr25_mark_iv * 100, 1)} vol pts`,
      ref?.put_call_oi_ratio != null && `put/call OI ${ref.put_call_oi_ratio.toFixed(2)}`,
    ].filter((s) => typeof s === 'string');
    return {
      ok: true,
      underlying,
      summary: `${underlying} index ${dollars(m.index)}, ${expiries.length} expiries. Reference expiry ${expiryLabel(r.code)} (first ≥ 7 days): ${facts.join(', ')}.`,
      data: { reference_expiry_code: r.code, expiries },
      warnings: expiries.filter((e) => e.rr25_mark_iv === null || e.bf25_mark_iv === null).map((e) => warn('rr25_unavailable', e.expiry_code)),
    };
  },
});
