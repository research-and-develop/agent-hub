/**
 * `hub wait --agent <name>` — the doorbell. Started in the background by an
 * agent just before it goes idle; blocks until a question that should wake
 * that agent arrives, prints it, and exits. The agent harness turns the exit
 * into a new turn, so the agent answers and starts the waiter again.
 *
 * Exit codes: 0 woken · 3 timed out · 4 the session ended · 1/2 errors.
 */
import { waitForWake } from '../../core/messages/wake';
import { AgentName, DEFAULT_WAIT_TIMEOUT_MS, WaitPoll, WaitTimeout, parseOrThrow } from '../../core/schemas';
import { HubError } from '../../core/errors';
import type { CliCommand } from '../command';
import { TOOL } from '../../core/toolNames';

export const EXIT_TIMEOUT = 3;
export const EXIT_ENDED = 4;

export const wait: CliCommand = {
  name: 'wait',
  summary: 'Block until a question for --agent <name> arrives, print it, exit (the idle-wake doorbell).',
  options: {
    agent: { type: 'string' },
    timeout: { type: 'string' },
    poll: { type: 'string' },
  },
  async run({ values }, ctx, io) {
    if (values.agent === undefined) throw new HubError('INVALID_INPUT', 'wait needs --agent <name>, the name the agent registered under.');
    const name = parseOrThrow(AgentName, values.agent, '--agent');
    const timeoutMs = values.timeout === undefined ? DEFAULT_WAIT_TIMEOUT_MS : parseOrThrow(WaitTimeout, values.timeout, '--timeout');
    const pollMs = values.poll === undefined ? undefined : parseOrThrow(WaitPoll, values.poll, '--poll');

    const abort = new AbortController();
    const onSignal = () => abort.abort();
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    try {
      const outcome = await waitForWake(ctx, name, { timeoutMs, pollMs, signal: abort.signal });
      if (outcome.status === 'ended') {
        io.out(`agent-hub: ${name}'s session ended; the waiter is stopping.`);
        return EXIT_ENDED;
      }
      if (outcome.status === 'timeout') {
        io.out(`agent-hub: no questions for ${name}. Start the waiter again if you are going idle.`);
        return EXIT_TIMEOUT;
      }
      const n = outcome.messages.length;
      io.out(`agent-hub: ${n} question${n === 1 ? '' : 's'} waiting for ${name}`);
      for (const m of outcome.messages) {
        io.out(`- from ${m.from} (${m.sent}${m.about ? `, about ${m.about}` : ''}): ${m.subject}  [${m.id}]`);
      }
      io.out(`Call ${TOOL.inbox}, answer with ${TOOL.reply}, then run "hub wait --agent ${name}" in the background again before going idle.`);
      return 0;
    } finally {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
    }
  },
};
