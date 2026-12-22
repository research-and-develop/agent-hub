/** Where an install applies from this cwd, and whether what it recorded still exists. */
import path from 'node:path';

import { parseSettings, recordedFiles, settingsFile, type ScopeDirs } from '../../adapters/claude/install';
import type { HubContext } from '../../core/context';
import { isHubError } from '../../core/errors';
import { InstallScope } from '../../core/schemas';
import type { InstallDeps } from './deps';

export interface Where {
  projectDir: string | null;
  commonDir: string | null;
}

/** This checkout's worktree and common git dir; nulls outside a repo (user scope still works). */
export function whereAmI(ctx: HubContext): Where {
  try {
    const dirs = ctx.gitDirs();
    return { projectDir: dirs.worktree, commonDir: dirs.commonDir };
  } catch (e) {
    if (isHubError(e) && e.code === 'NOT_A_GIT_REPO') return { projectDir: null, commonDir: null };
    throw e;
  }
}

export const samePath = (a: string, b: string): boolean =>
  process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);

export interface MissingHookFile {
  scope: InstallScope;
  /** The settings file whose hooks point at it. */
  settings: string;
  /** The node executable or dist/hook.js that is gone: those hooks do nothing. */
  missing: string;
}

/** Files our installed hooks run that no longer exist. A settings file we can't read says nothing. */
export function missingHookFiles(deps: InstallDeps, dirs: ScopeDirs): MissingHookFile[] {
  return InstallScope.options.flatMap((scope) => {
    const settings = settingsFile(scope, dirs);
    if (settings === null) return [];
    try {
      const files = recordedFiles(parseSettings(deps.fs.read(settings).text, settings));
      return files.filter((f) => !deps.exists(f)).map((missing) => ({ scope, settings, missing }));
    } catch {
      return [];
    }
  });
}
