/**
 * Whether `hub install claude` adds the doorbell (H4b): async +
 * asyncRewake hooks on Stop and SessionStart, verified only from Claude Code 2.1.353 on (the
 * capability table's `idle-wake`); an older or unreadable version might run
 * them synchronously and block every start and turn end, so they are left
 * out, with a note saying why. `--no-doorbell` leaves it out silently.
 */
import { claudeCapability } from '../../adapters/claude/capabilities';
import { versionInOutput } from '../../adapters/shared/version';
import { supportsDelivery } from '../../core/schemas';
import type { InstallDeps } from './deps';

export interface DoorbellDecision {
  doorbell: boolean;
  /** Why it was left out, for the user; null when added or turned off on purpose. */
  note: string | null;
}

export function decideDoorbell(deps: InstallDeps, exe: string | null, cwd: string, wanted: boolean): DoorbellDecision {
  if (!wanted) return { doorbell: false, note: null };
  const out = 'the doorbell (waking idle agents) is left out';
  if (exe === null) return { doorbell: false, note: `note: ${out}: without the claude CLI its version can't be checked.` };
  const run = deps.claude.run(exe, ['--version'], cwd);
  const version = run.status === 0 ? versionInOutput(run.output) : null;
  if (version === null) return { doorbell: false, note: `note: ${out}: couldn't read the Claude Code version (${run.output || `exit ${run.status}`}).` };
  if (!supportsDelivery(claudeCapability(version), 'idle-wake')) {
    return { doorbell: false, note: `note: ${out}: Claude Code ${version} is older than 2.1.353, the first version it was verified on. Update, then re-run hub install claude.` };
  }
  return { doorbell: true, note: null };
}
