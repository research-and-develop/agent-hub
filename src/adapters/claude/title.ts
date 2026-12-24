/**
 * Claude Code's side of a session's name: what a payload says the session is
 * called now goes to `syncTitle` (`core/agents/title.ts`), and a change of the
 * hub name is put in words for the agent.
 *
 * `/rename` runs no hook, so the hub learns a new name at the next prompt; a
 * doorbell's wake is one too.
 */
import type { HubContext } from '../../core/context';
import type { AgentRow } from '../../core/db/rows';
import { NO_NEWS, syncTitle, type TitleNews } from '../../core/agents/title';
import { TOOL } from '../../core/toolNames';
import { setsTitles } from './capabilities';
import type { SessionStartPayload, UserPromptSubmitPayload } from './payloads';

/** Best effort, like every hook write: a busy hub leaves it to the next prompt. */
export function followTitle(ctx: HubContext, agent: AgentRow, payload: SessionStartPayload | UserPromptSubmitPayload): TitleNews {
  // A session start takes a title too, but an agent can only have picked one in a turn.
  const canShow = payload.hook_event_name === 'UserPromptSubmit' && setsTitles(agent.harness_version);
  try {
    return syncTitle(ctx, agent, payload.session_title ?? null, canShow);
  } catch (e) {
    ctx.log.debug('could not follow the session name; the next prompt will', { error: e instanceof Error ? e.message : String(e) });
    return NO_NEWS;
  }
}

/** What the agent is told when its hub name changed in the middle of its work. */
export function renamedText({ from, to, base }: NonNullable<TitleNews['renamed']>): string {
  const old = `Messages to \`${from}\` still reach you.`;
  if (base === null) {
    return `agent-hub: this session has no name in Claude Code any more, so other agents know you as \`${to}\`, a default name. ${old} To take a name of your own, call ${TOOL.register} with a name and a one-line task.`;
  }
  const why = to === base ? "this session's name in Claude Code" : `after this session's name in Claude Code; another live session is called \`${base}\``;
  return `agent-hub: other agents know you as \`${to}\` now, ${why}. ${old}`;
}
