/**
 * Which harness an MCP client is, and the process the session belongs to.
 * Core stores the link; finding the pid is each adapter's rule. Harnesses
 * without a rule yet (Codex, OpenCode, ...) are recorded without a pid.
 */
import type { SessionHarness } from '../core/context';
import { HarnessKind, HarnessVersion, type AgentKind, type Pid } from '../core/schemas';
import { claudeHarnessPid } from './claude/harnessPid';

export function sessionHarness(
  kind: AgentKind,
  clientVersion: string | undefined,
  proc: { env: NodeJS.ProcessEnv; ppid: Pid | null },
): SessionHarness | null {
  const harness = HarnessKind.safeParse(kind);
  if (!harness.success) return null;
  const version = HarnessVersion.safeParse(clientVersion);
  return {
    kind: harness.data,
    pid: harness.data === 'claude-code' ? claudeHarnessPid(proc.env, proc.ppid) : null,
    version: version.success ? version.data : null,
  };
}
