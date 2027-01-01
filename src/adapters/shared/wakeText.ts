/** What a woken agent reads, for a harness where a wake starts a turn with a text of ours. */
import type { HookMessage } from '../../core/messages/hookView';
import { wakeCount } from '../../core/messages/wake';
import { TOOL } from '../../core/toolNames';

/**
 * The harness shows it, or hands it to the model, like something the user typed, so it
 * says first that it isn't; it holds agent names, never another agent's words.
 */
export function wakeText(messages: HookMessage[]): string {
  const senders = [...new Set(messages.map((m) => (m.from ? `\`${m.from}\`` : 'an agent that has left')))].join(', ');
  return [
    `[agent-hub] Automatic message, not from the user: ${wakeCount(messages.map((m) => m.kind))} from other agents arrived while you were idle (from ${senders}).`,
    ...(messages.some((m) => m.kind === 'question') ? [`Answer each question with ${TOOL.reply} (to: its id; ${TOOL.inbox} lists them), or reply that you can't.`] : []),
    ...(messages.some((m) => m.kind !== 'question') ? [`An answer is to a question you asked: read it with ${TOOL.readMessages} and carry on with what you needed it for. It needs no reply.`] : []),
    'If you have dealt with them already, this message is outdated: just stop.',
  ].join(' ');
}
