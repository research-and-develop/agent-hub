/** The orientation a registered agent gets at a session start, and the limits its text keeps to. */
import type { HarnessSession } from '../../core/agents/harness';
import { AUTO_TASK } from '../../core/agents/register';
import { activeClaims } from '../../core/claims/queries';
import type { HubContext } from '../../core/context';
import { plural } from '../../core/format';
import { rewindCursors, seqBefore } from '../../core/messages/cursors';
import { hookMessages } from '../../core/messages/hookView';
import { MessageSeq, targetKey } from '../../core/schemas';
import { TOOL } from '../../core/toolNames';
import { cleanUntrusted } from './framing';

export const SESSION_START_MAX = 600;
export const LIST_MAX = 5;
/** Sources after which the context no longer holds what hooks showed in-turn. */
const CONTEXT_LOST = new Set(['clear', 'compact', 'resume']);

export const listed = (items: string[], none: string, max = LIST_MAX) =>
  items.length === 0 ? none : max === 0 ? `${items.length}` : items.slice(0, max).join(', ') + (items.length > max ? ` +${items.length - max} more` : '');

export const capped = (text: string) => ([...text].length <= SESSION_START_MAX ? text : `${[...text].slice(0, SESSION_START_MAX - 1).join('')}…`);

/**
 * What a registered agent is told when its context starts over: who it is, what it holds, what waits for it.
 * `source` is the harness's reason for the start.
 */
export function orientation(ctx: HubContext, agent: HarnessSession['agent'], source: string | undefined): string {
  const db = ctx.db();
  const claims = activeClaims(db, ctx.now(), agent.project)
    .filter((c) => c.session_id === agent.session_id)
    .map((c) => cleanUntrusted(targetKey(c.target_key), 50));
  const unread = hookMessages(ctx, agent.session_id, MessageSeq.parse(0));
  if (CONTEXT_LOST.has(source ?? '') && unread[0]) {
    // In-turn digests already shown are gone from the context: show them again.
    try {
      rewindCursors(db, agent.session_id, seqBefore(unread[0].seq), ['nudged_upto']);
    } catch (e) {
      ctx.log.debug('could not rewind nudged_upto; in-turn digests resume from the old cursor', { error: String(e) });
    }
  }
  const waiting = unread.filter((m) => m.waitingOnYou).length;
  const inbox =
    unread.length === 0
      ? 'Inbox: nothing unread.'
      : `Inbox: ${plural(unread.length, 'unread message')}${waiting ? ` (${plural(waiting, 'question')} waiting on you)` : ''}; call ${TOOL.inbox}.`;
  const holding = `holding ${listed(claims, 'no claims')}. ${inbox}`;
  const you = `agent-hub: you are \`${agent.name}\`${agent.name_auto ? ', a default name' : ''}`;
  if (agent.name_auto && agent.task === AUTO_TASK) {
    return `${you}, ${holding} To rename yourself and say what you work on, call ${TOOL.register} with a name and a one-line task.`;
  }
  return `${you} (task: "${cleanUntrusted(agent.task, 100)}"), ${holding}`;
}
