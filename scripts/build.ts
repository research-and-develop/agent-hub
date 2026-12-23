/**
 * Bundle each entry point into ONE self-contained ESM file under dist/.
 *
 * Why bundle: hooks run on every agent tool call, so startup time is the
 * product. A single pre-bundled file starts in tens of ms; resolving a
 * node_modules tree or transpiling TS per call (tsx, npx) costs hundreds.
 *
 * dist/ is live (every open agent session runs hooks from it), so everything
 * is compiled in memory first: a failed build leaves the old files in place.
 *
 * Runs under Node's built-in type stripping (`node scripts/build.ts`), so it
 * may only use erasable TS syntax and must not import project modules.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

import { replaceFiles } from './replaceFiles.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const ENTRIES = [
  { in: 'src/mcp/index.ts', out: 'mcp' },
  { in: 'src/cli/index.ts', out: 'hub' },
  { in: 'src/hook/index.ts', out: 'hook' },
];

const dist = path.join(root, 'dist');

const bundles = await build({
  absWorkingDir: root,
  entryPoints: ENTRIES,
  outdir: 'dist',
  write: false,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  sourcemap: 'linked',
  legalComments: 'none',
  minify: true,
  logLevel: 'info',
  banner: { js: '#!/usr/bin/env node' },
}).catch(() => null); // esbuild has printed the errors

if (bundles === null) {
  process.stderr.write('Build failed. dist/ is unchanged: the last good build stays live.\n');
  process.exitCode = 1;
} else {
  replaceFiles(dist, bundles.outputFiles.map((f) => ({ name: path.relative(dist, f.path), contents: f.contents })));
}
