/**
 * Running the `claude` CLI (`claude mcp add/remove`). Found on PATH the way a
 * shell would (PATHEXT on Windows). A real executable is spawned directly; a
 * `.cmd`/`.bat` shim (an npm-installed claude) can only run through cmd.exe,
 * so it gets one quoted command line instead (Node refuses `.cmd` without a
 * shell, and deprecates passing an args array together with one).
 */
import { spawnSync } from 'node:child_process';

import { findOnPath } from '../../adapters/shared/findOnPath';
import { HubError } from '../../core/errors';

export interface RunResult {
  status: number;
  /** stdout and stderr together, trimmed. */
  output: string;
}

export interface ClaudeRunner {
  /** The claude executable, or null when it isn't on PATH. */
  locate(): string | null;
  run(exe: string, args: string[], cwd: string): RunResult;
}

/** One cmd.exe command line; every part double-quoted. Refuses what cmd.exe would reinterpret. */
export function cmdLine(exe: string, args: string[]): string {
  for (const part of [exe, ...args]) {
    if (/["%^&|<>\r\n]/.test(part)) {
      throw new HubError('INVALID_INPUT', `Can't pass ${JSON.stringify(part)} through cmd.exe safely. Install claude as an .exe, or move agent-hub to a path without " % ^ & | < >.`);
    }
  }
  return [exe, ...args].map((p) => `"${p}"`).join(' ');
}

export function nodeClaudeRunner(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): ClaudeRunner {
  return {
    locate: () => findOnPath('claude', env, platform),
    run(exe, args, cwd) {
      const viaShell = platform === 'win32' && /\.(cmd|bat)$/i.test(exe);
      const opts = { cwd, env, encoding: 'utf8' as const, windowsHide: true, timeout: 60_000 };
      const r = viaShell ? spawnSync(cmdLine(exe, args), { ...opts, shell: true }) : spawnSync(exe, args, opts);
      if (r.error) return { status: -1, output: r.error.message };
      return { status: r.status ?? -1, output: `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim() };
    },
  };
}
