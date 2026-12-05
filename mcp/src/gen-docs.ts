// Regenerates the example images in mcp/docs/ from the fixture data: npm run docs
import { mkdirSync, writeFileSync } from 'node:fs';
import { svgToPng } from './chart/raster';
import { inputSchema, type Ctx } from './contract';
import { FIXTURE_NOW, FIXTURE_SITE, fixtureSnapshot } from './testdata';
import { TOOLS } from './tools';

const ctx: Ctx = { snapshot: fixtureSnapshot(), now: FIXTURE_NOW, site: FIXTURE_SITE };
const dir = new URL('../../docs/', import.meta.url);
mkdirSync(dir, { recursive: true });

const examples: Array<{ file: string; tool: string; args: Record<string, unknown> }> = [
  {
    file: 'payoff-iron-condor.png',
    tool: 'price_strategy',
    args: {
      underlying: 'BTC',
      name: 'BTC iron condor',
      legs: [
        { side: 'long', type: 'put', strike: 45000, expiry: '25DEC26', size: 0.1 },
        { side: 'short', type: 'put', strike: 50000, expiry: '25DEC26', size: 0.1 },
        { side: 'short', type: 'call', strike: 58000, expiry: '25DEC26', size: 0.1 },
        { side: 'long', type: 'call', strike: 62000, expiry: '25DEC26', size: 0.1 },
      ],
    },
  },
  { file: 'vol-smile.png', tool: 'get_vol_surface', args: { underlying: 'BTC' } },
  { file: 'implied-distribution.png', tool: 'get_implied_distribution', args: { underlying: 'BTC', expiry: '25DEC26', levels: [50000, 60000] } },
];

for (const ex of examples) {
  const tool = TOOLS.find((t) => t.name === ex.tool);
  if (!tool) throw new Error(`no tool ${ex.tool}`);
  const out = tool.run(ctx, inputSchema(tool).parse(ex.args));
  if (!out.ok || !out.charts?.[0]) throw new Error(`${ex.tool} gave no chart`);
  const png = await svgToPng(out.charts[0].svg);
  writeFileSync(new URL(ex.file, dir), png);
  console.log(`docs/${ex.file}  ${png.length} bytes`);
}
