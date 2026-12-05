import { z } from 'zod';
import { INSTRUMENT_RE } from '../../../web/src/position/model';
import { historyChart } from '../chart/charts';
import { defineTool, dollars, fail, iv, round, usd, zUnderlying, zDetail, type Failure } from '../contract';

const WINDOWS = { '4h': 4 * 3_600_000, '24h': 24 * 3_600_000, '7d': 7 * 24 * 3_600_000 } as const;
type Window = keyof typeof WINDOWS;
const BUCKET: Record<Window, string> = { '4h': '5 minutes', '24h': '15 minutes', '7d': '1 hour' };
const SUMMARY_POINTS = 48;
const TIMEOUT_MS = 8_000;

/** The /api/history/{instrument} body: only the fields this tool reads. */
const Body = z.object({
  instrument_name: z.string(),
  count: z.number(),
  data: z.array(z.object({ time: z.string(), mark_price: z.number(), underlying_price: z.number(), mark_iv: z.number() })),
});
const Loaded = z.object({ body: Body, window: z.enum(['4h', '24h', '7d']), instrument: z.string() });

const HistoryData = z.object({
  instrument: z.string(),
  window: z.enum(['4h', '24h', '7d']),
  bucket: z.string().describe('The backend averages samples into buckets this wide.'),
  samples: z.number().describe('Buckets the backend returned with a price and an IV.'),
  shown: z.number().describe('Rows in series: all of them with detail "full", otherwise at most 48 spread evenly, first and last included.'),
  mark_price_usd: z.object({ first: z.number(), last: z.number(), high: z.number(), low: z.number() }),
  mark_iv: z.object({ first: z.number(), last: z.number(), high: z.number(), low: z.number() }).describe('Mark IV as a decimal.'),
  series: z.object({
    time: z.array(z.string()).describe('UTC ISO, bucket start.'),
    mark_price_usd: z.array(z.number()),
    underlying_price_usd: z.array(z.number()),
    mark_iv: z.array(z.number()).describe('Decimal.'),
  }),
});

const unavailable = (why: string): Failure => fail('history_unavailable', `${why} Price history needs the backend's TimescaleDB; the live tools still work.`);

export const getHistory = defineTool({
  name: 'get_history',
  title: 'Price and IV history of one option',
  description:
    "Mark price (USD) and mark IV of one listed option over the last 4 hours, 24 hours or 7 days, bucketed by the Options Desk backend (5 minutes, 15 minutes or 1 hour), with a line chart. " +
    'Instrument is a Deribit name such as BTC-25DEC26-60000-C (see get_chain). Fails with history_unavailable when the backend has no history store or no samples for the option.',
  input: {
    instrument: z.string().regex(INSTRUMENT_RE).describe('Deribit option name, for example BTC-25DEC26-60000-C.'),
    window: z.enum(['4h', '24h', '7d']).default('24h'),
    detail: zDetail,
  },
  data: HistoryData,
  async load({ api, fetch: get = fetch }, { instrument, window }) {
    const end = Date.now();
    const url = new URL(`/api/history/${instrument}`, api);
    url.searchParams.set('timeframe', window);
    url.searchParams.set('start_time', new Date(end - WINDOWS[window]).toISOString());
    url.searchParams.set('end_time', new Date(end).toISOString());
    let res: Response;
    try {
      res = await get(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: 'application/json' } });
    } catch (e) {
      console.error('get_history: backend read failed:', e);
      return unavailable('The backend did not answer the history request.');
    }
    if (res.status === 404) return unavailable('This backend does not serve history (HTTP 404).');
    if (res.status === 503) return unavailable('The backend reports history is not ready (HTTP 503).');
    if (res.status === 400) return fail('unknown_instrument', `The backend rejected ${instrument} (HTTP 400): ${(await res.text()).slice(0, 200)}`);
    if (!res.ok) return unavailable(`The backend answered HTTP ${res.status}.`);
    const parsed = Body.safeParse(await res.json().catch(() => null));
    if (!parsed.success) return unavailable('The backend returned a history body this server does not understand.');
    return { body: parsed.data, window, instrument };
  },
  run(ctx, input) {
    const loaded = Loaded.parse(ctx.loaded);
    const rows = loaded.body.data.filter((p) => p.mark_price > 0 && p.mark_iv > 0 && Number.isFinite(Date.parse(p.time)));
    if (rows.length < 2) return fail('no_quotes', `${input.instrument} has ${rows.length} usable samples in the last ${input.window}: it may be new, expired or thinly quoted. Try a longer window.`);
    const underlying = zUnderlying.parse(input.instrument.slice(0, 3));
    const times = rows.map((p) => Date.parse(p.time));
    const price = rows.map((p) => p.mark_price);
    const ivPct = rows.map((p) => p.mark_iv);
    const stat = (v: number[], f: (x: number) => number) => ({ first: f(v[0]), last: f(v[v.length - 1]), high: f(Math.max(...v)), low: f(Math.min(...v)) });
    const pick =
      input.detail === 'full' || rows.length <= SUMMARY_POINTS
        ? rows.map((_, i) => i)
        : Array.from({ length: SUMMARY_POINTS }, (_, i) => Math.round((i * (rows.length - 1)) / (SUMMARY_POINTS - 1)));
    const p = stat(price, usd);
    const v = stat(ivPct, (x) => iv(x) ?? 0);
    const change = ((price[price.length - 1] - price[0]) / price[0]) * 100;
    return {
      ok: true,
      underlying,
      summary:
        `${input.instrument}, last ${input.window}: mark ${dollars(p.first)} to ${dollars(p.last)} (${change >= 0 ? '+' : '−'}${Math.abs(round(change, 1))}%), high ${dollars(p.high)}, low ${dollars(p.low)}; ` +
        `mark IV ${round(v.first * 100, 1)}% to ${round(v.last * 100, 1)}%, range ${round(v.low * 100, 1)}% to ${round(v.high * 100, 1)}%. ${rows.length} buckets of ${BUCKET[input.window]}.`,
      data: {
        instrument: input.instrument,
        window: input.window,
        bucket: BUCKET[input.window],
        samples: rows.length,
        shown: pick.length,
        mark_price_usd: p,
        mark_iv: v,
        series: {
          time: pick.map((i) => new Date(times[i]).toISOString()),
          mark_price_usd: pick.map((i) => usd(price[i])),
          underlying_price_usd: pick.map((i) => usd(rows[i].underlying_price)),
          mark_iv: pick.map((i) => iv(ivPct[i]) ?? 0),
        },
      },
      warnings: [],
      charts: [historyChart({ title: `${input.instrument}, last ${input.window}`, times, priceUsd: price, ivPct }, WINDOWS[input.window])],
    };
  },
});
