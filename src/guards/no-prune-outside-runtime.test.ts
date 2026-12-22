/**
 * Pruning runs only from the MCP server's heartbeat timer (src/mcp/runtime.ts):
 * never in a tool call, a hook or the CLI, where it would delay an agent.
 */
import { describe, expect, it } from 'vitest';

import { SRC, isTestFile, listTsFiles, readCode, rel } from './sourceFiles';

const ALLOWED = new Set(['src/core/agents/prune.ts', 'src/mcp/runtime.ts']);

describe('pruneOld is called only by the runtime', () => {
  it('no other source file calls it', () => {
    const callers = listTsFiles(SRC)
      .filter((f) => !isTestFile(f) && !ALLOWED.has(rel(f).replace(/\\/g, '/')))
      .filter((f) => /\bpruneOld\s*\(/.test(readCode(f)))
      .map(rel);
    expect(callers).toEqual([]);
  });

  it('the runtime does call it', () => {
    const runtime = listTsFiles(SRC).find((f) => rel(f).replace(/\\/g, '/') === 'src/mcp/runtime.ts');
    expect(runtime && /\bpruneOld\s*\(/.test(readCode(runtime))).toBe(true);
  });
});
