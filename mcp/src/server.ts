import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ImageContent } from '@modelcontextprotocol/sdk/types.js';
import type { Chart } from './chart/charts';
import { svgToPng } from './chart/raster';
import { envelopeShape, fail, failureResult, inputSchema, toCallResult, type Failure, type Tool } from './contract';
import type { Market, Snapshot } from './market';
import { TOOLS } from './tools';

export const INSTRUCTIONS = [
  'Options Desk reads the live Deribit BTC and ETH option market and prices simulated strategies with the code behind the Builder at optiondashboard.site.',
  'Results are simulated. Never describe them as orders, fills or positions.',
  'Quote `summary` and numbers as returned; end with the `links.builder` URL. Strategy, surface, distribution and history results also carry a PNG chart: show it.',
].join('\n');

export interface Deps {
  market: Market;
  /** Backend origin, for tools that read an endpoint beside the market snapshot. */
  api: URL;
  fetch?: typeof fetch;
  site: URL;
  version: string;
}

export function createServer(deps: Deps): McpServer {
  const server = new McpServer({ name: 'options-desk', version: deps.version }, { instructions: INSTRUCTIONS });
  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: inputSchema(tool),
        outputSchema: envelopeShape(tool.name, tool.data),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      (args) => call(tool, args, deps),
    );
  }
  return server;
}

/** Arguments arrive parsed by the SDK against tool.input. Stack traces go to stderr only: stdout is the stdio transport. */
async function call(tool: Tool, args: Parameters<Tool['run']>[1], deps: Deps): Promise<CallToolResult> {
  let snap: Snapshot;
  try {
    snap = await deps.market.snapshot();
  } catch (e) {
    console.error(`${tool.name}: market read failed:`, e);
    return failureResult(tool.name, fail('upstream_unavailable', 'The Options Desk backend did not answer; try again shortly.'));
  }
  const now = Date.now();
  let loaded: unknown;
  if (tool.load) {
    try {
      loaded = await tool.load({ api: deps.api, fetch: deps.fetch }, args);
    } catch (e) {
      console.error(`${tool.name}: load failed:`, e);
      return failureResult(tool.name, fail('upstream_unavailable', 'The Options Desk backend did not answer; try again shortly.'));
    }
    if (isFailure(loaded)) return failureResult(tool.name, loaded);
  }
  try {
    const outcome = tool.run({ snapshot: snap, now, site: deps.site, loaded }, args);
    const result = toCallResult(tool.name, snap, outcome, now);
    if (!outcome.ok || !outcome.charts?.length) return result;
    return { ...result, content: [...result.content, ...(await Promise.all(outcome.charts.map(imageBlock)))] };
  } catch (e) {
    console.error(`${tool.name}: failed:`, e);
    return failureResult(tool.name, fail('internal_error', 'The server failed to compute this result.'));
  }
}

const isFailure = (v: unknown): v is Failure => typeof v === 'object' && v !== null && 'ok' in v && v.ok === false;

async function imageBlock(chart: Chart): Promise<ImageContent> {
  return { type: 'image', data: Buffer.from(await svgToPng(chart.svg)).toString('base64'), mimeType: 'image/png' };
}
