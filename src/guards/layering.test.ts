/**
 * Import layering:
 *
 *   core      ← node builtins only. Pure, harness-agnostic.
 *   mcp       ← core, adapters.
 *   cli       ← core, adapters. NOT mcp: dist/hub.js runs on every agent
 *               tool call (hooks), so the server must never be bundled into it.
 *   adapters  ← core only. Never the DB directly — via core.
 *               adapters/shared imports no harness's adapter.
 *   hook      ← core, adapters. dist/hook.js runs on every agent tool
 *               call: no mcp, no cli.
 *   plugin    ← runs inside OpenCode's server: only the datatypes, the log, the
 *               tool names and what it shares with our side of its pipe (PLUGIN_MAY).
 *               Never the DB, and nothing that could block.
 *
 * `import type` is exempt (erased at build). Tests may also import vitest,
 * and esbuild (to bundle an entry a test runs as a real child process).
 */
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { ROOT, SRC, isTestFile, layerOf, listTsFiles, readCode, rel, valueImports } from './sourceFiles';

const RULES: Record<string, { layers: string[]; packages: RegExp[] }> = {
  core: { layers: ['core'], packages: [] },
  mcp: { layers: ['core', 'mcp', 'adapters'], packages: [] },
  cli: { layers: ['core', 'cli', 'adapters'], packages: [] },
  adapters: { layers: ['core', 'adapters'], packages: [] },
  hook: { layers: ['core', 'adapters', 'hook'], packages: [] },
  plugin: { layers: ['plugin', 'core', 'adapters'], packages: [] },
  guards: { layers: ['guards', 'core', 'mcp', 'cli', 'adapters', 'hook', 'plugin'], packages: [] },
};
/** Of the other layers, all that plugin code may import. Its tests may look at more. */
const PLUGIN_MAY = [/^core\/(schemas|z)(\/|$)/, /^core\/(log|toolNames)$/, /^adapters\/opencode\/(wire|sessionId)$/];

const PACKAGE_JSON = path.join(ROOT, 'package.json');

function violation(file: string, spec: string): string | null {
  if (spec.startsWith('node:')) return null;
  const rule = RULES[layerOf(file)];
  if (!rule) return `file is outside a known layer`;
  if (spec.startsWith('.')) {
    const target = path.resolve(path.dirname(file), spec);
    if (target === PACKAGE_JSON) return null;
    if (!target.startsWith(SRC + path.sep)) return `relative import leaves src/: ${spec}`;
    const layer = layerOf(target);
    if (layerOf(file) === 'plugin' && layer !== 'plugin' && !isTestFile(file)) {
      const inside = path.relative(SRC, target).split(path.sep).join('/');
      return PLUGIN_MAY.some((p) => p.test(inside)) ? null : `plugin may not import ${inside}`;
    }
    return rule.layers.includes(layer) ? null : `${layerOf(file)} may not import ${layer} (${spec})`;
  }
  if (isTestFile(file) && /^(vitest|esbuild)(\/|$)/.test(spec)) return null;
  return rule.packages.some((p) => p.test(spec)) ? null : `${layerOf(file)} may not import package "${spec}"`;
}

describe('the layering rule itself', () => {
  const at = (...parts: string[]) => path.join(SRC, ...parts);
  it.each([
    ['cli imports adapters', at('cli', 'commands', 'x.ts'), '../../adapters/claude/x', null],
    ['mcp imports adapters', at('mcp', 'server.ts'), '../adapters/harness', null],
    ['adapters import core', at('adapters', 'claude', 'x.ts'), '../../core/schemas', null],
    ['adapters import cli', at('adapters', 'claude', 'x.ts'), '../../cli/io', 'adapters may not import cli'],
    ['adapters import mcp', at('adapters', 'claude', 'x.ts'), '../../mcp/server', 'adapters may not import mcp'],
    ['core imports a package', at('core', 'x.ts'), 'zod', 'may not import package'],
    ['mcp imports a package', at('mcp', 'x.ts'), '@modelcontextprotocol/sdk/server/mcp.js', 'may not import package'],
    ['core imports adapters', at('core', 'x.ts'), '../adapters/harness', 'core may not import adapters'],
    ['cli imports mcp', at('cli', 'x.ts'), '../mcp/server', 'cli may not import mcp'],
    ['hook imports adapters', at('hook', 'run.ts'), '../adapters/claude/dispatch', null],
    ['hook imports cli', at('hook', 'run.ts'), '../cli/io', 'hook may not import cli'],
    ['plugin imports the datatypes', at('plugin', 'x.ts'), '../core/schemas', null],
    ['plugin imports the wire', at('plugin', 'hooks', 'x.ts'), '../../adapters/opencode/wire', null],
    ['plugin imports our side of the pipe', at('plugin', 'x.ts'), '../adapters/opencode/dispatch', 'plugin may not import adapters/opencode/dispatch'],
    ['plugin imports the DB', at('plugin', 'x.ts'), '../core/db/open', 'plugin may not import core/db/open'],
    ['plugin imports mcp', at('plugin', 'x.ts'), '../mcp/server', 'plugin may not import mcp/server'],
    ['mcp imports plugin', at('mcp', 'x.ts'), '../plugin/state', 'mcp may not import plugin'],
    ['hook imports mcp', at('hook', 'run.ts'), '../mcp/server', 'hook may not import mcp'],
  ])('%s', (_name, file, spec, problem) => {
    const v = violation(file, spec);
    if (problem === null) expect(v).toBeNull();
    else expect(v).toContain(problem);
  });
});

describe('adapters/shared', () => {
  const shared = path.join(SRC, 'adapters', 'shared') + path.sep;
  it.each(listTsFiles(SRC).filter((f) => f.startsWith(shared)).map((f) => [rel(f), f]))('%s imports no harness adapter', (_rel, file) => {
    const targets = valueImports(readCode(file)).filter((s) => s.startsWith('.')).map((s) => path.resolve(path.dirname(file), s));
    expect(targets.filter((t) => layerOf(t) === 'adapters' && !t.startsWith(shared))).toEqual([]);
  });
});

describe('import layering', () => {
  it.each(listTsFiles(SRC).map((f) => [rel(f), f]))('%s', (_rel, file) => {
    const problems = valueImports(readCode(file)).flatMap((spec) => {
      const v = violation(file, spec);
      return v ? [v] : [];
    });
    expect(problems).toEqual([]);
  });
});
