/**
 * Finding and running the `codex` CLI. On Windows npm puts a `codex.cmd` on
 * PATH: a script that starts Node, which starts the native `codex.exe`. That
 * `.exe` is run directly, chosen by the launcher's own rule (`bin/codex.js`,
 * 0.179.0), so never one that an old update left behind elsewhere.
 */
import { execFile } from 'node:child_process';
import path from 'node:path';

import { findOnPath, isFile } from '../shared/findOnPath';

export interface FindCodexSeam {
  platform?: NodeJS.Platform;
  arch?: string;
  exists?: (file: string) => boolean;
}

const TRIPLES: Partial<Record<string, string>> = { x64: 'x86_64-pc-windows-msvc', arm64: 'aarch64-pc-windows-msvc' };

/** The `codex` to start, without a shell; null when there is none that can be. */
export function findCodex(env: NodeJS.ProcessEnv, { platform = process.platform, arch = process.arch, exists = isFile }: FindCodexSeam = {}): string | null {
  const found = findOnPath('codex', env, platform, exists);
  if (found === null || platform !== 'win32' || /\.exe$/i.test(found)) return found;
  const triple = TRIPLES[arch];
  if (triple === undefined) return null;
  const { join, dirname } = path.win32;
  const scope = join(dirname(found), 'node_modules', '@openai');
  const native = `codex-win32-${arch}`;
  // As Node resolves the package from bin/codex.js: inside codex, else beside it. The launcher then looks nowhere else.
  const pkg = [join(scope, 'codex', 'node_modules', '@openai', native), join(scope, native)].find((dir) => exists(join(dir, 'package.json')));
  const exe = join(pkg ?? join(scope, 'codex'), 'vendor', triple, 'bin', 'codex.exe');
  return exists(exe) ? exe : null;
}

export type CodexRun =
  /** `status` null: it could not be started, or a signal ended it. */
  | { kind: 'exited'; status: number | null; output: string }
  /** Stopped after `timeoutMs`: what it had done by then is unknown. */
  | { kind: 'timeout' };

/** Run it once: no shell, no window, output kept away from ours (stdout is the MCP protocol). Never rejects. */
export function runCodex(exe: string, args: readonly string[], opts: { env: NodeJS.ProcessEnv; timeoutMs: number; cwd?: string }): Promise<CodexRun> {
  return new Promise((resolve) => {
    const { timeoutMs, ...rest } = opts;
    try {
      const child = execFile(exe, [...args], { ...rest, timeout: timeoutMs, windowsHide: true, encoding: 'utf8' }, (error, stdout, stderr) => {
        if (error?.killed) return resolve({ kind: 'timeout' });
        const output = `${stdout}\n${stderr}`.trim() || (error?.message ?? '');
        resolve({ kind: 'exited', status: error === null ? 0 : typeof error.code === 'number' ? error.code : null, output });
      });
      child.stdin?.on('error', () => undefined);
      child.stdin?.end();
    } catch (e) {
      resolve({ kind: 'exited', status: null, output: e instanceof Error ? e.message : String(e) });
    }
  });
}
