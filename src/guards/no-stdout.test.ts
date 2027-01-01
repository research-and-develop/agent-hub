/**
 * stdout is a protocol channel: the MCP stdio transport (dist/mcp.js) and
 * the hook JSON contract (dist/hub.js hook …). One stray console.log
 * corrupts both — and it fails only inside a real agent, never in a test.
 *
 * - src/core, src/adapters: no console.*, no process.stdout. Log through
 *   core/log.ts (stderr).
 * - src/mcp: the same, but for the transport itself, protocol/stdio.ts.
 * - src/cli: only cli/io.ts touches stdout; commands write through CliIo.
 * - src/hook: only hook/io.ts touches stdout (one JSON object per run).
 * - src/plugin: nothing at all. It runs inside OpenCode, whose output isn't ours.
 */
import { describe, expect, it } from 'vitest';

import { SRC, isTestFile, layerOf, listTsFiles, readCode, rel } from './sourceFiles';

const BANNED = /\bconsole\s*\.\s*\w+|\bprocess\s*\.\s*stdout\b/;
const ALLOWED = new Set(['src/cli/io.ts', 'src/hook/io.ts', 'src/mcp/protocol/stdio.ts']);

const files = listTsFiles(SRC).filter(
  (f) => !isTestFile(f) && ['core', 'mcp', 'cli', 'adapters', 'hook', 'plugin'].includes(layerOf(f)) && !ALLOWED.has(rel(f)),
);

describe('nothing writes to stdout behind the protocol\'s back', () => {
  it.each(files.map((f) => [rel(f), f]))('%s', (_rel, file) => {
    const lines = readCode(file).split('\n');
    const hits = lines.flatMap((line, i) => (BANNED.test(line) ? [`${i + 1}: ${line.trim()}`] : []));
    expect(hits, 'log via core/log.ts (stderr) or write via CliIo').toEqual([]);
  });
});
