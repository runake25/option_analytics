// The pictures cannot drift from the text: each chart's model is compared to the tool's own numbers, and every chart is
// rasterized and read back as a PNG, in process and through an MCP client.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { expiryLabel } from '../../web/src/lib/format';
import { pngInfo, svgToPng } from './chart/raster';
import type { Chart } from './chart/charts';
import { dollars, inputSchema, type Ctx, type Outcome } from './contract';
import { createServer } from './server';
import { FIXTURE_NOW, FIXTURE_SITE, fixtureSnapshot } from './testdata';
import { TOOLS } from './tools';

let failures = 0;
let passes = 0;
function ok(cond: unknown, msg: string): void {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);
  if (cond) passes++;
  else failures++;
}

const snap = fixtureSnapshot();
const ctx: Ctx = { snapshot: snap, now: FIXTURE_NOW, site: FIXTURE_SITE };
function run(name: string, args: Record<string, unknown>): Extract<Outcome<Record<string, any>>, { ok: true }> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  const out = tool.run(ctx, inputSchema(tool).parse(args)) as Outcome<Record<string, any>>;
  if (!out.ok) throw new Error(`${name}: ${out.error.message}`);
  return out;
}

async function pngOk(chart: Chart, label: string): Promise<void> {
  const png = await svgToPng(chart.svg);
  const info = pngInfo(png);
  ok(info !== null, `${label}: PNG signature is valid`);
  ok(info !== null && info.width === 960 && info.height === 540, `${label}: dimensions ${info?.width}x${info?.height}`);
  ok(png.length > 15_000 && png.length < 400_000, `${label}: ${png.length} bytes is a drawn chart, not blank or huge`);
  ok(chart.svg.includes('Underlying price') || chart.svg.includes('Strike / forward') || chart.svg.includes('Settlement price') || chart.svg.includes('Time (UTC)'), `${label}: x axis is labelled`);
}

const call = (side: 'long' | 'short', type: 'call' | 'put', strike: number) => ({ side, type, strike, expiry: '25DEC26', size: 0.1 });
const BOOKS: Record<string, unknown[]> = {
  'bear call spread': [call('short', 'call', 55000), call('long', 'call', 60000)],
  'iron condor': [call('long', 'put', 45000), call('short', 'put', 50000), call('short', 'call', 58000), call('long', 'call', 62000)],
  'long call': [call('long', 'call', 55000)],
  'short strangle': [{ side: 'short', type: 'put', delta: -0.16, expiry: '25DEC26', size: 0.1 }, { side: 'short', type: 'call', delta: 0.16, expiry: '25DEC26', size: 0.1 }],
  'covered call': [{ side: 'long', type: 'underlying', size: 1 }, call('short', 'call', 60000)],
};

for (const [label, legs] of Object.entries(BOOKS)) {
  const out = run('price_strategy', { underlying: 'BTC', legs });
  const chart = out.charts?.[0];
  if (!chart) {
    ok(false, `${label}: price_strategy returns a chart`);
    continue;
  }
  const d = out.data;
  const be = chart.model.vlines.filter((v) => v.kind === 'breakeven').map((v) => v.x);
  ok(be.length === d.breakevens_usd.length && be.every((x, i) => Math.abs(x - d.breakevens_usd[i]) < 0.01), `${label}: chart breakevens ${be.map(Math.round)} are the data's ${d.breakevens_usd}`);
  const spot = chart.model.vlines.find((v) => v.kind === 'spot')?.x;
  ok(spot !== undefined && Math.abs(spot - snap.markets.BTC.index) < 1, `${label}: chart marks spot at the index`);
  const [atExpiry, today] = chart.model.panels[0].series;
  ok(atExpiry.name.startsWith('At expiry') && today.name === 'Today', `${label}: curves are at expiry and today`);
  const hi = Math.max(...atExpiry.ys);
  const lo = Math.min(...atExpiry.ys);
  if (typeof d.max_profit_usd === 'number') ok(Math.abs(hi - d.max_profit_usd) < 0.01, `${label}: top of the curve ${hi.toFixed(2)} is max profit ${d.max_profit_usd}`);
  else ok(hi > 0, `${label}: unbounded profit, curve rises to ${hi.toFixed(0)}`);
  if (typeof d.max_loss_usd === 'number') ok(lo >= d.max_loss_usd - 0.01 && (!['bear call spread', 'iron condor'].includes(label) || Math.abs(lo - d.max_loss_usd) < 0.01), `${label}: bottom of the curve ${lo.toFixed(2)} against max loss ${d.max_loss_usd}`);
  ok(chart.svg.includes(`Max profit ${dollars(out.data.max_profit_usd)}`) && chart.svg.includes(`max loss ${dollars(out.data.max_loss_usd)}`), `${label}: subtitle prints max profit and loss as the summary does`);
  ok(chart.model.vlines.every((v) => chart.svg.includes(v.label)), `${label}: every marker label is in the SVG`);
  if (label === 'iron condor') await pngOk(chart, label);
}

// Table-driven cross-check: the curve at each breakeven is zero.
{
  const out = run('price_strategy', { underlying: 'BTC', legs: BOOKS['iron condor'] });
  const c = out.charts?.[0];
  const s = c?.model.panels[0].series[0];
  ok(
    !!c && !!s && out.data.breakevens_usd.every((b: number) => {
      const i = s.xs.findIndex((x) => Math.abs(x - b) < 0.01);
      return i >= 0 && Math.abs(s.ys[i]) < 0.5;
    }),
    'iron condor: the plotted curve crosses zero at each breakeven',
  );
}

{
  const out = run('get_vol_surface', { underlying: 'BTC' });
  const chart = out.charts?.[0];
  ok(chart?.kind === 'vol_smile', 'get_vol_surface returns a smile chart');
  if (chart) {
    await pngOk(chart, 'smile');
    const series = chart.model.panels[0].series;
    const dots = series.filter((s) => s.dots);
    ok(dots.length >= 2 && dots.length <= 4, `smile: ${dots.length} expiries drawn`);
    let worst = 0;
    for (const e of out.data.expiries.filter((x: any) => x.svi)) {
      const i = series.findIndex((s) => s.dots && s.name.startsWith(expiryLabel(e.expiry_code)));
      if (i < 0) continue;
      const curve = series[i + 1];
      const j = curve.xs.findIndex((x) => x >= 1);
      if (j <= 0) continue;
      const t = (1 - curve.xs[j - 1]) / (curve.xs[j] - curve.xs[j - 1]);
      const atm = curve.ys[j - 1] + t * (curve.ys[j] - curve.ys[j - 1]);
      worst = Math.max(worst, Math.abs(atm - e.svi.atm_iv * 100));
    }
    ok(worst < 0.3, `smile: each fitted curve passes through the tool's ATM IV (worst gap ${worst.toFixed(3)} vol pts)`);
  }
}

{
  const out = run('get_implied_distribution', { underlying: 'BTC', expiry: '25DEC26', levels: [50000, 60000] });
  const chart = out.charts?.[0];
  ok(chart?.kind === 'implied_distribution', 'get_implied_distribution returns a density chart');
  if (chart) {
    await pngOk(chart, 'density');
    const m = (kind: string) => chart.model.vlines.find((v) => v.kind === kind)?.x ?? NaN;
    ok(Math.abs(m('median') - out.data.median_usd) < 0.01, `density: median marker ${m('median')} is the data's ${out.data.median_usd}`);
    ok(Math.abs(m('range_low') - out.data.range_1sigma_usd[0]) < 0.01 && Math.abs(m('range_high') - out.data.range_1sigma_usd[1]) < 0.01, 'density: 1σ markers are the data range');
    const { xs, ys } = chart.model.panels[0].series[0];
    let area = 0;
    for (let i = 1; i < xs.length; i++) area += ((ys[i] + ys[i - 1]) / 2) * (xs[i] - xs[i - 1]);
    area /= 1000;
    ok(Math.abs(area - 0.996) < 0.01, `density: the plotted curve holds ${area.toFixed(4)} of the probability between the 0.2% and 99.8% quantiles`);
    const levels = chart.model.vlines.filter((v) => v.kind === 'level').map((v) => v.x);
    ok(levels.join() === '50000,60000', `density: user levels are marked: ${levels}`);
  }
}

// Over MCP: the image block follows the text and decodes to a PNG.
{
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer({ market: { snapshot: () => Promise.resolve(snap) }, api: new URL('http://localhost:1'), site: FIXTURE_SITE, version: 'check' }).connect(serverSide);
  const client = new Client({ name: 'charts-check', version: '0' });
  await client.connect(clientSide);
  const cases: Array<[string, Record<string, unknown>]> = [
    ['price_strategy', { underlying: 'BTC', legs: BOOKS['iron condor'] }],
    ['get_vol_surface', { underlying: 'ETH' }],
    ['get_implied_distribution', { underlying: 'ETH' }],
  ];
  for (const [name, args] of cases) {
    const res = await client.callTool({ name, arguments: args });
    const content = Array.isArray(res.content) ? res.content : [];
    const img = content.find((c) => c.type === 'image');
    const info = img && 'data' in img && typeof img.data === 'string' ? pngInfo(Buffer.from(img.data, 'base64')) : null;
    ok(!res.isError && content[0]?.type === 'text' && img && 'mimeType' in img && img.mimeType === 'image/png' && info?.width === 960, `${name} over MCP: text first, then a 960 px PNG image block`);
  }
  const plain = await client.callTool({ name: 'get_chain', arguments: { underlying: 'BTC' } });
  ok(Array.isArray(plain.content) && plain.content.every((c) => c.type === 'text'), 'a tool without a chart returns text only');
  await client.close();
}

console.log(`charts.check: ${passes} passed, ${failures} failed`);
if (failures) throw new Error(`${failures} check(s) failed`);
