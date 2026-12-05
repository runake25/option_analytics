import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

const CHECKS = ['../web/src/vol/density.check.ts', 'src/market.check.ts', 'src/book.check.ts', 'src/tools.check.ts', 'src/behaviour.check.ts', 'src/charts.check.ts', 'src/position.check.ts', 'src/history.check.ts'];

for (const file of process.argv.length > 2 ? process.argv.slice(2) : CHECKS) {
  const outfile = `dist/checks/${basename(file, '.ts')}.mjs`;
  await build({ absWorkingDir: root, entryPoints: [file], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'warning', loader: { '.wasm': 'binary', '.ttf': 'binary' } });
  const run = spawnSync(process.execPath, [outfile], { cwd: root, stdio: 'inherit' });
  if (run.status !== 0) {
    console.error(`${file} failed`);
    process.exit(1);
  }
}
