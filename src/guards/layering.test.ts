/**
 * Import layering:
 *
 *   core      ← zod + node builtins only. Pure, harness-agnostic.
 *   mcp       ← core, the MCP SDK.
 *   cli       ← core. NOT mcp: dist/hub.js runs on every agent tool call
 *               (hooks), so the SDK must never be bundled into it.
 *   adapters  ← core (and cli helpers). Never the DB directly — via core.
 *
 * `import type` is exempt (erased at build). Tests may also import vitest.
 */
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { ROOT, SRC, isTestFile, layerOf, listTsFiles, readCode, rel, valueImports } from './sourceFiles';

const RULES: Record<string, { layers: string[]; packages: RegExp[] }> = {
  core: { layers: ['core'], packages: [/^zod$/] },
  mcp: { layers: ['core', 'mcp'], packages: [/^zod$/, /^@modelcontextprotocol\/sdk\//] },
  cli: { layers: ['core', 'cli'], packages: [/^zod$/] },
  adapters: { layers: ['core', 'cli', 'adapters'], packages: [/^zod$/] },
  guards: { layers: ['guards', 'core', 'mcp', 'cli', 'adapters'], packages: [] },
};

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
    return rule.layers.includes(layer) ? null : `${layerOf(file)} may not import ${layer} (${spec})`;
  }
  if (isTestFile(file) && /^vitest(\/|$)/.test(spec)) return null;
  if (isTestFile(file) && /^@modelcontextprotocol\/sdk\//.test(spec) && layerOf(file) === 'mcp') return null;
  return rule.packages.some((p) => p.test(spec)) ? null : `${layerOf(file)} may not import package "${spec}"`;
}

describe('import layering', () => {
  it.each(listTsFiles(SRC).map((f) => [rel(f), f]))('%s', (_rel, file) => {
    const problems = valueImports(readCode(file)).flatMap((spec) => {
      const v = violation(file, spec);
      return v ? [v] : [];
    });
    expect(problems).toEqual([]);
  });
});
