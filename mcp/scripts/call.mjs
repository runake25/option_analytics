// Calls tools on the built server and prints each result; image blocks are saved as PNG files.
//   node scripts/call.mjs list
//   node scripts/call.mjs get_chain '{"underlying":"BTC"}' price_strategy '{...}'
// MCP_URL=http://127.0.0.1:8090/mcp calls a running --http server instead of spawning one over stdio.
// PNG_DIR=/some/dir sets where images go (default: the current directory), as <dir>/mcp-<tool>-<n>.png.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { writeFileSync } from 'node:fs';

const argv = process.argv.slice(2);
const env = { ...getDefaultEnvironment(), OD_API_URL: process.env.OD_API_URL ?? 'http://backend:8080' };
const client = new Client({ name: 'options-desk-call', version: '0.0.0' });
await client.connect(
  process.env.MCP_URL
    ? new StreamableHTTPClientTransport(new URL(process.env.MCP_URL))
    : new StdioClientTransport({ command: process.execPath, args: ['dist/server.mjs'], env, stderr: 'inherit' }),
);
const { tools } = await client.listTools();

if (argv.length === 0 || argv[0] === 'list') {
  console.log(JSON.stringify({ instructions: client.getInstructions(), tools }, null, 2));
} else {
  const dir = process.env.PNG_DIR ?? '.';
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i];
    const args = JSON.parse(argv[i + 1] ?? '{}');
    const result = await client.callTool({ name, arguments: args });
    const body = result.isError ? result.content.map((c) => c.text).join('\n') : JSON.stringify(result.structuredContent, null, 2);
    console.log(`### ${name} ${JSON.stringify(args)}${result.isError ? ' (isError)' : ''}\n${body}\n`);
    result.content
      .filter((c) => c.type === 'image')
      .forEach((c, n) => {
        const file = `${dir}/mcp-${name}-${n + 1}.png`;
        writeFileSync(file, Buffer.from(c.data, 'base64'));
        console.log(`image: ${c.mimeType}, ${c.data.length} base64 chars, saved to ${file}\n`);
      });
  }
}
await client.close();
