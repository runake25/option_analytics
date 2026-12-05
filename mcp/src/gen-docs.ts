// Regenerates the example images in mcp/docs/ from the live backend: OD_API_URL=http://localhost:8080 npm run docs
// (default https://optiondashboard.site). Optional second output directory: DOCS_COPY_DIR.
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { svgToPng } from './chart/raster';
import { inputSchema, type Ctx } from './contract';
import { createMarket } from './market';
import { TOOLS } from './tools';

const api = new URL(process.env.OD_API_URL ?? 'https://optiondashboard.site');
const snapshot = await createMarket(api).snapshot();
const ctx: Ctx = { snapshot, now: Date.now(), site: new URL('https://optiondashboard.site') };
const btc = snapshot.markets.BTC;
const expiry = btc.reference?.summary.code;
if (!expiry) throw new Error('the backend has no reference expiry');
const spot = btc.index;
const roundTo = (v: number, step: number) => Math.round(v / step) * step;

const dir = new URL('../../docs/', import.meta.url);
mkdirSync(dir, { recursive: true });

const leg = (side: 'long' | 'short', type: 'call' | 'put', delta: number) => ({ side, type, delta, expiry, size: 0.1 });
const examples: Array<{ file: string; tool: string; args: Record<string, unknown> }> = [
  {
    file: 'payoff-iron-condor.png',
    tool: 'price_strategy',
    args: { underlying: 'BTC', name: 'BTC iron condor', legs: [leg('long', 'put', -0.05), leg('short', 'put', -0.16), leg('short', 'call', 0.16), leg('long', 'call', 0.05)] },
  },
  { file: 'vol-smile.png', tool: 'get_vol_surface', args: { underlying: 'BTC' } },
  { file: 'implied-distribution.png', tool: 'get_implied_distribution', args: { underlying: 'BTC', expiry, levels: [roundTo(spot * 0.9, 1000), roundTo(spot * 1.1, 1000)] } },
];

for (const ex of examples) {
  const tool = TOOLS.find((t) => t.name === ex.tool);
  if (!tool) throw new Error(`no tool ${ex.tool}`);
  const out = tool.run(ctx, inputSchema(tool).parse(ex.args));
  if (!out.ok) throw new Error(`${ex.tool}: ${out.error.message}`);
  if (!out.charts?.[0]) throw new Error(`${ex.tool} gave no chart`);
  const png = await svgToPng(out.charts[0].svg);
  writeFileSync(new URL(ex.file, dir), png);
  console.log(`docs/${ex.file}  ${png.length} bytes  (${out.summary.slice(0, 100)})`);
}
if (process.env.DOCS_COPY_DIR) {
  const map: Record<string, string> = { 'payoff-iron-condor.png': 'mcp-payoff.png', 'vol-smile.png': 'mcp-vol-smile.png', 'implied-distribution.png': 'mcp-distribution.png' };
  for (const [from, to] of Object.entries(map)) copyFileSync(new URL(from, dir), `${process.env.DOCS_COPY_DIR}/${to}`);
}
