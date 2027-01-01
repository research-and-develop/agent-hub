/**
 * What goes into dist/: each entry point as ONE self-contained ESM file,
 * compiled in memory. Used by build.ts, and by bundle.test.ts to run the real
 * thing.
 *
 * Why bundle: hooks run on every agent tool call, so startup time is the
 * product. A single pre-bundled file starts in tens of ms; resolving a
 * node_modules tree or transpiling TS per call (tsx, npx) costs hundreds.
 *
 * Runs under Node's built-in type stripping, so it may only use erasable TS
 * syntax and must not import project modules.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

import type { NewFile } from './replaceFiles.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const dist = path.join(root, 'dist');

/** Started with Node, each as a program. */
const PROGRAMS = [
  { in: 'src/mcp/index.ts', out: 'mcp' },
  { in: 'src/cli/index.ts', out: 'hub' },
  { in: 'src/hook/index.ts', out: 'hook' },
];
/** Loaded by OpenCode, which runs on Bun. `hub install opencode` copies them to its plugin folder. */
const PLUGIN = [
  { in: 'src/plugin/server.ts', out: 'opencode-server' },
  { in: 'src/plugin/tui.ts', out: 'opencode-tui' },
];

/** The files of dist/. Rejects when the code doesn't compile; esbuild has then printed why, unless `silent`. */
export async function bundle(logLevel: 'info' | 'silent' = 'info'): Promise<NewFile[]> {
  const common = { absWorkingDir: root, outdir: 'dist', write: false, bundle: true, platform: 'node', format: 'esm', legalComments: 'none', minify: true, logLevel } as const;
  const programs = build({
    ...common,
    entryPoints: PROGRAMS,
    // Older than the Node the hub needs: an old Node must still be able to read
    // the file, to say that it is too old (src/core/nodeVersion.ts).
    target: 'node18',
    sourcemap: 'linked',
    banner: { js: '#!/usr/bin/env node' },
  });
  const plugin = build({
    ...common,
    entryPoints: PLUGIN,
    target: 'es2022',
    // Written by the installer beside the copied file. It has to stay an import: OpenCode reloads the plugin when an imported file changes.
    external: ['./config.json'],
    supported: { 'import-attributes': true },
  });
  const outputFiles = (await Promise.all([programs, plugin])).flatMap((r) => r.outputFiles);
  return outputFiles.map((f) => ({ name: path.relative(dist, f.path), contents: f.contents }));
}
