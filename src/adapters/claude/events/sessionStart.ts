/**
 * H1 — SessionStart: tell an unregistered agent to register, or re-orient a
 * registered one (after /clear, /compact or resume its context lost who it
 * is, what it holds and what waits for it).
 *
 * The hook can run before the MCP server is up (they start concurrently), so
 * with no row yet it never says "you are registered", even with
 * AGENT_HUB_NAME set. Output stays under 600 characters.
 */
import { looksLive } from '../../../core/agents/liveness';
import { listLiveAgents } from '../../../core/agents/queries';
import { activeClaims } from '../../../core/claims/queries';
import type { HubContext } from '../../../core/context';
import { plural } from '../../../core/format';
import { rewindCursors, seqBefore } from '../../../core/messages/cursors';
import { hookMessages } from '../../../core/messages/hookView';
import { AgentName, MessageSeq, targetKey } from '../../../core/schemas';
import { TOOL } from '../../../core/toolNames';
import { addContext, cleanUntrusted, type HookOutput } from '../output';
import type { SessionStartPayload } from '../payloads';
import type { ClaudeHookCall } from './index';

export const SESSION_START_MAX = 600;
const LIST_MAX = 5;
/** Sources after which the context no longer holds what hooks showed in-turn. */
const CONTEXT_LOST = new Set(['clear', 'compact', 'resume']);

const listed = (items: string[], none: string) =>
  items.length === 0 ? none : items.slice(0, LIST_MAX).join(', ') + (items.length > LIST_MAX ? ` +${items.length - LIST_MAX} more` : '');

const capped = (text: string) => ([...text].length <= SESSION_START_MAX ? text : `${[...text].slice(0, SESSION_START_MAX - 1).join('')}…`);

function liveHere(ctx: HubContext): string {
  const now = ctx.now();
  const live = listLiveAgents(ctx.db()).filter((a) => looksLive(a, now, ctx.isPidAlive));
  return listed(
    live.map((a) => `\`${a.name}\` ("${cleanUntrusted(a.task, 60)}")`),
    'no other agents',
  );
}

function registerNudge(call: ClaudeHookCall<SessionStartPayload>): string {
  const name = AgentName.safeParse(call.env.AGENT_HUB_NAME?.trim() ?? '');
  const ask = name.success
    ? `agent-hub should register you as \`${name.data}\` (AGENT_HUB_NAME). Call ${TOOL.register} with name \`${name.data}\` and a one-line task before editing; that also fixes a name conflict.`
    : `agent-hub: this session is not registered. Before editing, call ${TOOL.register} with your name (your session name) and a one-line task.`;
  return call.ctx ? `${ask} Live here: ${liveHere(call.ctx)}.` : ask;
}

function reorient(ctx: HubContext, call: ClaudeHookCall<SessionStartPayload>): string {
  const agent = call.session?.agent;
  if (!agent) return '';
  const db = ctx.db();
  const claims = activeClaims(db, ctx.now(), agent.project)
    .filter((c) => c.session_id === agent.session_id)
    .map((c) => cleanUntrusted(targetKey(c.target_key), 50));
  const unread = hookMessages(ctx, agent.session_id, MessageSeq.parse(0));
  if (CONTEXT_LOST.has(call.payload.source ?? '') && unread[0]) {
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
  return `agent-hub: you are \`${agent.name}\` (task: "${cleanUntrusted(agent.task, 100)}"), holding ${listed(claims, 'no claims')}. ${inbox}`;
}

/** One stale checkout migrating the shared file silences every other build's hooks: say so, not only in a log. */
function schemaLine(schema: { found: number; known: number }): string {
  const fix =
    schema.found < schema.known
      ? 'Run `hub status` from this agent-hub build (it migrates the file), then restart this session.'
      : 'This agent-hub build is older than the file: rebuild it (`npm run build`), then restart this session.';
  return `agent-hub: hooks are off here. The hub database is at schema v${schema.found}, and this build knows v${schema.known}. ${fix} Hub tools may still answer.`;
}

export function sessionStart(call: ClaudeHookCall<SessionStartPayload>): HookOutput | null {
  if (call.noHub === 'schema' && call.schema) return addContext('SessionStart', capped(schemaLine(call.schema)));
  const text = call.ctx && call.session ? reorient(call.ctx, call) : registerNudge(call);
  return text ? addContext('SessionStart', capped(text)) : null;
}
