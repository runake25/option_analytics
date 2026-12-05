import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createMarket } from './market';
import { createServer, type Deps } from './server';

declare const __VERSION__: string;

const USAGE = `options-desk-mcp ${__VERSION__}
Read-only, simulation-only MCP server for the Options Desk BTC and ETH option market.

  node dist/server.mjs          serve MCP over stdio
  node dist/server.mjs --http   serve stateless Streamable HTTP: POST /mcp, GET /health

Environment
  OD_API_URL   Options Desk backend (default https://optiondashboard.site)
  OD_SITE_URL  origin for Builder links (default https://optiondashboard.site)
  PORT         HTTP port with --http (default 8090)
  HOST         HTTP bind address with --http (default 127.0.0.1; the container sets 0.0.0.0)`;

const DEFAULT_URL = 'https://optiondashboard.site';
const MAX_BODY = 64 * 1024;
const MAX_IN_FLIGHT = 8;
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

type Config =
  | { mode: 'help' }
  | { mode: 'invalid'; reason: string }
  | { mode: 'stdio' | 'http'; api: URL; site: URL; port: number; host: string };

function parseConfig(env: NodeJS.ProcessEnv, argv: readonly string[]): Config {
  if (argv.includes('--help') || argv.includes('-h')) return { mode: 'help' };
  const unknown = argv.filter((a) => a !== '--http');
  if (unknown.length) return { mode: 'invalid', reason: `unknown argument ${unknown[0]}` };
  const api = httpUrl(env.OD_API_URL ?? DEFAULT_URL);
  if (!api) return { mode: 'invalid', reason: `OD_API_URL is not an http(s) URL: ${env.OD_API_URL}` };
  const site = httpUrl(env.OD_SITE_URL ?? DEFAULT_URL);
  if (!site) return { mode: 'invalid', reason: `OD_SITE_URL is not an http(s) URL: ${env.OD_SITE_URL}` };
  const http = argv.includes('--http');
  // PORT and HOST only matter to the HTTP server; a stdio client may inherit odd values for them.
  const port = Number(env.PORT || 8090);
  if (http && (!Number.isInteger(port) || port < 1 || port > 65535)) return { mode: 'invalid', reason: `PORT is not a port number: ${env.PORT}` };
  // An empty HOST is "unset", not "every interface".
  const host = env.HOST || '127.0.0.1';
  return { mode: http ? 'http' : 'stdio', api, site, port, host };
}

function httpUrl(raw: string): URL | null {
  const url = URL.canParse(raw) ? new URL(raw) : null;
  return url && (url.protocol === 'https:' || url.protocol === 'http:') ? url : null;
}

function reply(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body));
}

const rpcError = (code: number, message: string) => ({ jsonrpc: '2.0', error: { code, message }, id: null });

function readBody(req: IncomingMessage): Promise<{ body: string } | { oversized: true }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY) chunks.push(chunk);
      // Refuse as soon as the cap is crossed; the rest of the stream is never read.
      else resolve({ oversized: true });
    });
    req.on('end', () => resolve({ body: Buffer.concat(chunks).toString('utf8') }));
    req.on('error', reject);
  });
}

/**
 * The Host headers a loopback bind answers to, or null for any other bind. A page on another site can resolve its own
 * name to 127.0.0.1 and post to a local server; its Host header still names that site, so it gets a 403.
 */
function loopbackHosts(host: string, port: number): string[] | null {
  return LOOPBACK.has(host) ? [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`] : null;
}

let inFlight = 0;

async function handleHttp(req: IncomingMessage, res: ServerResponse, deps: Deps, allowedHosts: string[] | null): Promise<void> {
  // A target such as "///" or "/\\" is not a URL path; it is a request for something that does not exist.
  const target = req.url ?? '/';
  if (!URL.canParse(target, 'http://localhost')) return reply(res, 404, { error: 'not found' });
  const path = new URL(target, 'http://localhost').pathname;
  if (path === '/health') return req.method === 'GET' ? reply(res, 200, { status: 'ok', version: deps.version }) : reply(res, 405, { error: 'method not allowed' }, { allow: 'GET' });
  if (path !== '/mcp') return reply(res, 404, { error: 'not found' });
  if (req.method !== 'POST') return reply(res, 405, rpcError(-32000, 'Method not allowed: this server is stateless, POST only.'), { allow: 'POST' });
  // DNS-rebinding guard on loopback binds. Host names are case-insensitive (RFC 9110 7.2), so compare lowercased.
  if (allowedHosts && !allowedHosts.includes((req.headers.host ?? '').toLowerCase())) {
    return reply(res, 403, rpcError(-32000, `Invalid Host header: ${req.headers.host ?? ''}`));
  }
  if (inFlight >= MAX_IN_FLIGHT) return reply(res, 503, rpcError(-32000, 'Server busy: retry in a second.'), { 'retry-after': '1' });
  inFlight++;
  res.on('close', () => inFlight--);
  if (Number(req.headers['content-length']) > MAX_BODY) return reply(res, 413, rpcError(-32600, 'Request body over 64 KB.'), { connection: 'close' });
  const read = await readBody(req);
  if ('oversized' in read) return reply(res, 413, rpcError(-32600, 'Request body over 64 KB.'), { connection: 'close' });
  let message: unknown;
  try {
    message = JSON.parse(read.body);
  } catch {
    return reply(res, 400, rpcError(-32700, 'Parse error'));
  }
  if (Array.isArray(message)) return reply(res, 400, rpcError(-32600, 'Batching is not supported: send one JSON-RPC message per POST.'));
  const server = createServer(deps);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.on('close', () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, message);
}

// As PID 1 in a container, node ignores SIGTERM unless it is handled.
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => process.exit(0));

const config = parseConfig(process.env, process.argv.slice(2));
switch (config.mode) {
  case 'help':
    console.log(USAGE);
    break;
  case 'invalid':
    console.error(`${config.reason}\n\n${USAGE}`);
    process.exitCode = 2;
    break;
  case 'stdio':
  case 'http': {
    const deps: Deps = { market: createMarket(config.api), api: config.api, site: config.site, version: __VERSION__ };
    if (config.mode === 'stdio') {
      await createServer(deps).connect(new StdioServerTransport());
      break;
    }
    const allowedHosts = loopbackHosts(config.host, config.port);
    createHttpServer({ requestTimeout: 10_000 }, (req, res) => {
      handleHttp(req, res, deps, allowedHosts).catch((e: unknown) => {
        console.error('http request failed:', e);
        if (!res.headersSent) reply(res, 500, rpcError(-32603, 'Internal error'));
      });
    }).listen(config.port, config.host, () => console.error(`options-desk-mcp ${__VERSION__} listening on ${config.host}:${config.port}, backend ${config.api.origin}`));
  }
}
