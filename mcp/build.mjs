import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const FORBIDDEN = [
  /node_modules\/(react|react-dom|react-router|react-router-dom|zustand)\//,
  /\.tsx$/,
  /web\/src\/(store|data|shell|ui|contexts)\//,
  /web\/src\/lib\/(api|connection|use\w+)\.ts$/,
];

const { version } = JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8'));

const result = await build({
  absWorkingDir: import.meta.dirname,
  entryPoints: ['src/main.ts'],
  outfile: 'dist/server.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  metafile: true,
  logLevel: 'warning',
  loader: { '.wasm': 'binary', '.ttf': 'binary' },
  define: { __VERSION__: JSON.stringify(version) },
});

const inputs = Object.keys(result.metafile.inputs);
const bad = inputs.filter((p) => FORBIDDEN.some((re) => re.test(p)));
if (bad.length) {
  console.error(`dist/server.mjs reached browser-only modules:\n  ${bad.join('\n  ')}`);
  process.exit(1);
}
const web = inputs.filter((p) => p.startsWith('../web/src/'));
const bytes = result.metafile.outputs['dist/server.mjs'].bytes;
console.log(`dist/server.mjs ${(bytes / 1024).toFixed(0)} KB, ${inputs.length} inputs, ${web.length} from web/src: ${web.map((p) => p.slice(11)).join(', ')}`);
