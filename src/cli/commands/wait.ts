/**
 * `hub wait [--agent <name>]` — the doorbell. Started in the background by an
 * agent just before it goes idle; blocks until a message that should wake
 * that agent (a question, or an answer to one it asked) arrives, prints it, and exits. The agent harness turns the exit
 * into a new turn, so the agent answers and starts the waiter again.
 *
 * Without --agent it waits for the session of the Claude Code process it runs
 * under (CLAUDE_PID, which Claude Code's Bash tool sets), and only a live one:
 * a recently ended session would make it exit at once.
 *
 * Exit codes: 0 woken · 3 timed out · 4 the session ended · 1/2 errors.
 */
import { claudeHarnessPid } from '../../adapters/claude/harnessPid';
import { findSessionByHarness } from '../../core/agents/harness';
import { sweepDeadSessions } from '../../core/agents/liveness';
import type { HubContext } from '../../core/context';
import type { AgentRow } from '../../core/db/rows';
import { HubError } from '../../core/errors';
import { buildViews } from '../../core/messages/views';
import { waitForSessionWake, waitForWake, wakeCount, type WaitOptions, type WaitOutcome } from '../../core/messages/wake';
import { AgentName, DEFAULT_WAIT_TIMEOUT_MS, WaitPoll, WaitTimeout, parseOrThrow } from '../../core/schemas';
import { TOOL } from '../../core/toolNames';
import type { CliCommand } from '../command';

export const EXIT_TIMEOUT = 3;
export const EXIT_ENDED = 4;

/** The live session of the Claude Code process this command runs under. */
function ownClaudeSession(ctx: HubContext): AgentRow {
  const pid = claudeHarnessPid(ctx.env, null);
  if (pid === null) {
    throw new HubError(
      'INVALID_INPUT',
      'wait needs --agent <name> (the name the agent registered under), or must run inside a Claude Code session, whose Bash tool sets CLAUDE_PID.',
    );
  }
  sweepDeadSessions(ctx);
  const found = findSessionByHarness(ctx, 'claude-code', pid);
  if (!found || found.state !== 'live') {
    throw new HubError(
      'NOT_FOUND',
      `No live agent-hub session belongs to this Claude Code process (CLAUDE_PID ${pid}). Call ${TOOL.register} first, or pass --agent <name>.`,
    );
  }
  return found.agent;
}

async function waitFor(ctx: HubContext, agentFlag: string | undefined, opts: WaitOptions): Promise<WaitOutcome> {
  if (agentFlag !== undefined) return waitForWake(ctx, parseOrThrow(AgentName, agentFlag, '--agent'), opts);
  const agent = ownClaudeSession(ctx);
  return waitForSessionWake(ctx, agent.session_id, { ...opts, sweep: false, view: (rows, me) => buildViews(ctx, rows, me) });
}

export const wait: CliCommand = {
  name: 'wait',
  summary: 'Block until a question or an answer for this agent (--agent <name>, or this Claude Code session) arrives, print it, exit.',
  options: {
    agent: { type: 'string' },
    timeout: { type: 'string' },
    poll: { type: 'string' },
  },
  async run({ values }, ctx, io) {
    const agentFlag = typeof values.agent === 'string' ? values.agent : undefined;
    const timeoutMs = values.timeout === undefined ? DEFAULT_WAIT_TIMEOUT_MS : parseOrThrow(WaitTimeout, values.timeout, '--timeout');
    const pollMs = values.poll === undefined ? undefined : parseOrThrow(WaitPoll, values.poll, '--poll');

    const abort = new AbortController();
    const onSignal = () => abort.abort();
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    try {
      const outcome = await waitFor(ctx, agentFlag, { timeoutMs, pollMs, signal: abort.signal });
      const name = outcome.agent.name;
      const again = agentFlag === undefined ? 'hub wait' : `hub wait --agent ${name}`;
      if (outcome.status === 'ended') {
        io.out(`agent-hub: ${name}'s session ended; the waiter is stopping.`);
        return EXIT_ENDED;
      }
      if (outcome.status === 'timeout') {
        io.out(`agent-hub: no question or answer for ${name}. Start the waiter again if you are going idle.`);
        return EXIT_TIMEOUT;
      }
      io.out(`agent-hub: ${wakeCount(outcome.messages.map((m) => m.kind))} waiting for ${name}`);
      for (const m of outcome.messages) {
        io.out(`- from ${m.from} (${m.sent}${m.about ? `, about ${m.about}` : ''}): ${m.subject}  [${m.id}]`);
      }
      io.out(`Call ${TOOL.inbox}, answer questions with ${TOOL.reply}, then run "${again}" in the background again before going idle.`);
      return 0;
    } finally {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
    }
  },
};
