/**
 * Dependency discipline. Every agent must be able to run the hub on Windows
 * with nothing but Node installed, so:
 *
 * - there are no runtime dependencies: schemas are src/core/z, the MCP
 *   protocol is src/mcp/protocol. The list below is the allowlist (adding one
 *   is a design decision, made here, in review);
 * - no RUNTIME package (anything bundled into dist/) may run an install
 *   script — install scripts are how native modules arrive, and native
 *   modules are what break on Windows;
 * - dev-only packages with one are allowlisted by name, each with a reason.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { ROOT } from './sourceFiles';

const RUNTIME_DEPENDENCIES: string[] = [];
const DEV_INSTALL_SCRIPT_ALLOWLIST: Record<string, string> = {
  esbuild: 'postinstall only verifies its platform binary; build-time only, never in dist/',
  fsevents: 'macOS-only optional dependency of the vitest watcher; never installed on Windows',
};

const readJson = (file: string) => JSON.parse(readFileSync(path.join(ROOT, file), 'utf8')) as Record<string, unknown>;

describe('dependencies', () => {
  it('runtime dependencies are exactly the allowlist', () => {
    const deps = Object.keys((readJson('package.json').dependencies ?? {}) as Record<string, string>).sort();
    expect(deps).toEqual([...RUNTIME_DEPENDENCIES].sort());
  });

  const packages = (readJson('package-lock.json').packages ?? {}) as Record<string, { hasInstallScript?: boolean; dev?: boolean }>;
  const scripted = Object.entries(packages)
    .filter(([, meta]) => meta.hasInstallScript)
    .map(([key, meta]) => ({ name: key.replace(/^.*node_modules\//, ''), dev: meta.dev === true }));

  it('no runtime package runs an install script', () => {
    expect(
      scripted.filter((p) => !p.dev).map((p) => p.name),
      'a runtime package with an install script is probably native — find a pure-JS/WASM alternative',
    ).toEqual([]);
  });

  it('dev packages with install scripts are allowlisted with a reason', () => {
    expect(scripted.filter((p) => p.dev && !(p.name in DEV_INSTALL_SCRIPT_ALLOWLIST)).map((p) => p.name)).toEqual([]);
  });
});
