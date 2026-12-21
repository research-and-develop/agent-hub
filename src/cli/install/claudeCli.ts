/**
 * Running the `claude` CLI (`claude mcp add/remove`). Found on PATH the way a
 * shell would (PATHEXT on Windows). A real executable is spawned directly; a
 * `.cmd`/`.bat` shim (an npm-installed claude) can only run through cmd.exe,
 * so it gets one quoted command line instead (Node refuses `.cmd` without a
 * shell, and deprecates passing an args array together with one).
 */
import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import path from 'node:path';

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

const isFile = (p: string) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

/** First `name` on PATH (with each PATHEXT extension on Windows), or null. */
export function findOnPath(name: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform, exists: (p: string) => boolean = isFile): string | null {
  const win = platform === 'win32';
  const pathApi = win ? path.win32 : path.posix;
  const dirs = (env.PATH ?? env.Path ?? '').split(win ? ';' : ':').filter(Boolean);
  const exts = win ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = pathApi.join(dir.replace(/^"|"$/g, ''), name + ext.toLowerCase());
      if (exists(candidate)) return candidate;
    }
  }
  return null;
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
