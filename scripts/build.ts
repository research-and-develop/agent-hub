/**
 * Bundle each entry point into ONE self-contained ESM file under dist/.
 *
 * Why bundle: hooks run on every agent tool call, so startup time is the
 * product. A single pre-bundled file starts in tens of ms; resolving a
 * node_modules tree or transpiling TS per call (tsx, npx) costs hundreds.
 *
 * Runs under Node's built-in type stripping (`node scripts/build.ts`), so it
 * may only use erasable TS syntax and must not import project modules.
 */
import { rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const ENTRIES = [
  { in: 'src/mcp/index.ts', out: 'mcp' },
  { in: 'src/cli/index.ts', out: 'hub' },
  { in: 'src/hook/index.ts', out: 'hook' },
];

rmSync(path.join(root, 'dist'), { recursive: true, force: true });

await build({
  absWorkingDir: root,
  entryPoints: ENTRIES,
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  sourcemap: 'linked',
  legalComments: 'none',
  minify: true,
  logLevel: 'info',
  // Some bundled deps are CommonJS and call require(); give ESM output one.
  banner: {
    js: [
      '#!/usr/bin/env node',
      "import { createRequire as __hubCreateRequire } from 'node:module';",
      'const require = __hubCreateRequire(import.meta.url);',
    ].join('\n'),
  },
});
