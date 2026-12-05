import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const argv = process.argv.slice(2);
const env = { ...getDefaultEnvironment(), OD_API_URL: process.env.OD_API_URL ?? 'http://backend:8080' };
const client = new Client({ name: 'options-desk-call', version: '0.0.0' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: ['dist/server.mjs'], env, stderr: 'inherit' }));
const { tools } = await client.listTools();

if (argv.length === 0 || argv[0] === 'list') {
  console.log(JSON.stringify({ instructions: client.getInstructions(), tools }, null, 2));
} else {
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i];
    const args = JSON.parse(argv[i + 1] ?? '{}');
    const result = await client.callTool({ name, arguments: args });
    const body = result.isError ? result.content.map((c) => c.text).join('\n') : JSON.stringify(result.structuredContent, null, 2);
    console.log(`### ${name} ${JSON.stringify(args)}${result.isError ? ' (isError)' : ''}\n${body}\n`);
  }
}
await client.close();
