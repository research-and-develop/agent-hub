/**
 * Claude Code's process id, as seen from a process it started. Verified on
 * 2.1.352 (F0, fixtures/2.1.352/processes.json):
 *
 * - hooks and the Bash tool get `CLAUDE_PID`;
 * - the MCP server doesn't, but Claude Code spawns it directly, so its parent
 *   is Claude Code. That holds only without a launcher in between, which is
 *   why `hub install claude` refuses a `node` that is one (Volta's).
 *
 * Pure: env and ppid are arguments.
 */
import { Pid } from '../../core/schemas';

export function claudeHarnessPid(env: NodeJS.ProcessEnv, ppid: Pid | null): Pid | null {
  const raw = env.CLAUDE_PID?.trim() ?? '';
  const fromEnv = /^\d+$/.test(raw) ? Pid.safeParse(Number(raw)) : null;
  return fromEnv?.success ? fromEnv.data : ppid;
}
