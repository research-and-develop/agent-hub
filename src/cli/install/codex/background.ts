/**
 * Codex runs its sessions, and so our hooks, in a background process started from a
 * copy of Codex in its home. That copy is updated apart from the `codex` on PATH and
 * can stay behind it (0.179.0 under a 0.180.0 command, seen 2027-01-01).
 *
 * Its version is read from the copy's own file: `codex app-server daemon version`
 * fails while the process isn't running, and the old copy is what starts next.
 */
import path from 'node:path';

import { CALLERS_SINCE, namesItsCallers } from '../../../adapters/codex/capabilities';
import { isObject } from '../../../adapters/codex/install';
import { atLeast, parseVersion } from '../../../adapters/shared/version';
import type { InstallDeps } from '../deps';

export const backgroundFile = (home: string): string => path.join(home, 'packages', 'app-server-daemon', 'current', 'codex-package.json');

/** Null when there is no such copy, or its file says something else than we know. */
function backgroundVersion(deps: InstallDeps): string | null {
  try {
    const pkg: unknown = JSON.parse(deps.fs.read(backgroundFile(deps.codexHome)).text ?? 'null');
    return isObject(pkg) && typeof pkg.version === 'string' ? pkg.version : null;
  } catch {
    return null;
  }
}

const HOW = 'To update it, close your Codex windows and run: codex app-server daemon update (on Windows in PowerShell; from Git Bash it fails).';

/** What to say when the background copy is older than the `codex` on PATH (`cli`); null when there is nothing to say. */
export function backgroundNote(deps: InstallDeps, cli: string): string | null {
  const background = backgroundVersion(deps);
  const [theirs, ours] = [parseVersion(background ?? ''), parseVersion(cli)];
  if (background === null || theirs === null || ours === null || atLeast(theirs, ours)) return null;
  const oldest = CALLERS_SINCE.join('.');
  return namesItsCallers(background)
    ? `note: Codex's background process, which runs the hooks, is still ${background}. That works, but your codex command is ${cli}. ${HOW}`
    : `warning: the hooks won't run yet: Codex's background process, which runs them, is still ${background}, and they need ${oldest}. ${HOW}`;
}
