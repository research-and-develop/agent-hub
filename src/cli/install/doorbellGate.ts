/**
 * Whether `hub install claude` adds the doorbell (H4b). It is an async +
 * asyncRewake Stop hook, verified only from Claude Code 2.1.353 on (the
 * capability table's `idle-wake`); an older or unreadable version might run
 * it synchronously and block every turn end for 19 minutes, so it is left
 * out, with a note saying why. `--no-doorbell` leaves it out silently.
 */
import { claudeCapability } from '../../adapters/claude/capabilities';
import { HarnessVersion, supportsDelivery } from '../../core/schemas';
import type { InstallDeps } from './deps';

export interface DoorbellDecision {
  doorbell: boolean;
  /** Why it was left out, for the user; null when added or turned off on purpose. */
  note: string | null;
}

/** `claude --version` prints e.g. `2.1.353 (Claude Code)`. */
export function claudeVersionOf(output: string): HarnessVersion | null {
  const m = /\d+\.\d+\.\d+\S*/.exec(output);
  const parsed = m ? HarnessVersion.safeParse(m[0]) : null;
  return parsed?.success ? parsed.data : null;
}

export function decideDoorbell(deps: InstallDeps, exe: string | null, cwd: string, wanted: boolean): DoorbellDecision {
  if (!wanted) return { doorbell: false, note: null };
  const out = 'the doorbell (waking idle agents) is left out';
  if (exe === null) return { doorbell: false, note: `note: ${out}: without the claude CLI its version can't be checked.` };
  const run = deps.claude.run(exe, ['--version'], cwd);
  const version = run.status === 0 ? claudeVersionOf(run.output) : null;
  if (version === null) return { doorbell: false, note: `note: ${out}: couldn't read the Claude Code version (${run.output || `exit ${run.status}`}).` };
  if (!supportsDelivery(claudeCapability(version), 'idle-wake')) {
    return { doorbell: false, note: `note: ${out}: Claude Code ${version} is older than 2.1.353, the first version it was verified on. Update, then re-run hub install claude.` };
  }
  return { doorbell: true, note: null };
}
