// Runs every *.check.ts under src/ (or the files given as arguments).
// Each check is a plain script that exits non-zero on failure.
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const discovered = readdirSync(join(root, 'src'), { recursive: true })
  .filter((f) => f.endsWith('.check.ts'))
  .map((f) => join('src', f))
  .sort();
const files = process.argv.length > 2 ? process.argv.slice(2) : discovered;

const failed = [];
for (const file of files) {
  const outfile = join('node_modules/.checks', relative('src', file).replaceAll('/', '_').replace(/\.ts$/, '.mjs'));
  await build({ absWorkingDir: root, entryPoints: [file], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'warning' });
  console.log(`\n== ${file}`);
  if (spawnSync(process.execPath, [outfile], { cwd: root, stdio: 'inherit' }).status !== 0) failed.push(file);
}
console.log(`\n${files.length - failed.length}/${files.length} check files passed`);
if (failed.length) {
  console.error(`failed: ${failed.join(', ')}`);
  process.exit(1);
}
