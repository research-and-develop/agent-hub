/**
 * H1 — SessionStart: re-orient a registered agent (after /clear, /compact or
 * resume its context lost who it is, what it holds and what waits for it),
 * or tell a session with no row yet how it joins.
 *
 * The hook can run before the MCP server is up (they start concurrently), so
 * with no row yet it never says "you are registered". When the server will
 * join by itself (AGENT_HUB_NAME, or a default name unless
 * AGENT_HUB_AUTO_REGISTER=0) it says the name comes with the first hub reply,
 * never "register first". A session named in Claude Code gets that name on the
 * hub (`../title.ts`): here when it has a row, else from the doorbell that
 * waits for the row, or at the first prompt. Live agents: this project's, then
 * a count of the rest. Output stays under 600 characters.
 */
import { defaultName, defaultNameStem } from '../../../core/agents/defaultName';
import { looksLive } from '../../../core/agents/liveness';
import { nameFromTitle } from '../../../core/agents/names';
import { findLiveByName, getAgent, listLiveAgents } from '../../../core/agents/queries';
import { givenTask } from '../../../core/agents/task';
import { autoRegisterFromEnv, type HubContext } from '../../../core/context';
import type { AgentRow } from '../../../core/db/rows';
import { sameProject } from '../../../core/project';
import { AgentName } from '../../../core/schemas';
import { TOOL } from '../../../core/toolNames';
import { cleanUntrusted } from '../../shared/framing';
import { LIST_MAX, SESSION_START_MAX, capped, listed, orientation } from '../../shared/orient';
import { addContext, type HookOutput } from '../output';
import type { SessionStartPayload } from '../payloads';
import { followTitle } from '../title';
import type { ClaudeHookCall } from './index';

function nameAndTask(a: AgentRow): string {
  const task = givenTask(a.task);
  return task === null ? `\`${a.name}\`` : `\`${a.name}\` ("${cleanUntrusted(task, 60)}")`;
}

/** This project's live agents (as many as fit after `lead`), then a count of the rest. */
function liveHere(ctx: HubContext, lead: string): string {
  const now = ctx.now();
  const project = ctx.project();
  const live = listLiveAgents(ctx.db()).filter((a) => looksLive(a, now, ctx.isPidAlive));
  const here = live.filter((a) => sameProject(a.project, project)).map(nameAndTask);
  const elsewhere = live.length - here.length;
  const line = (max: number) => {
    const list = listed(here, 'no other agents', max);
    return `${lead} Live here: ${list}${elsewhere === 0 ? '' : `; ${elsewhere} more elsewhere (${TOOL.listAgents})`}.`;
  };
  // Fewer names rather than a cut: the count of the others must survive the cap.
  for (let max = LIST_MAX; max > 0; max--) {
    const text = line(max);
    if ([...text].length <= SESSION_START_MAX) return text;
  }
  return line(0);
}

/** Another live session has `name`, so the one now starting will get a number with it. */
function isTaken(ctx: HubContext, name: AgentName): boolean {
  const holder = findLiveByName(ctx.db(), name);
  return holder !== null && looksLive(holder, ctx.now(), ctx.isPidAlive);
}

/** What a session with no row yet is told: how it will join, or that it must register. */
function joinNote(call: ClaudeHookCall<SessionStartPayload>): string {
  const name = AgentName.safeParse(call.env.AGENT_HUB_NAME?.trim() ?? '');
  if (name.success) {
    return `agent-hub registers you as \`${name.data}\` (AGENT_HUB_NAME) as it starts; your first hub tool reply confirms it. Call ${TOOL.register} with that name and a one-line task to say what you work on; if the name is taken, with another one.`;
  }
  const title = call.payload.session_title;
  const own = title === undefined ? null : nameFromTitle(title);
  const joins = autoRegisterFromEnv(call.env).on;
  if (joins && own) {
    const as = call.ctx && isTaken(call.ctx, own) ? `\`${own}-<n>\` (another live session is called \`${own}\`)` : `\`${own}\``;
    return `agent-hub registers you as ${as}, this session's name in Claude Code, as it starts; your first hub tool reply confirms it. Call ${TOOL.register} with that name and a one-line task to say what you work on.`;
  }
  if (joins) {
    const like = call.ctx ? ` (\`${defaultName(defaultNameStem(call.ctx.project(), call.ctx.cwd), 1).replace(/-1$/, '-<n>')}\`)` : '';
    return `agent-hub gives this session a default name${like} as it starts; your first hub tool reply shows it. To use your own name and say what you work on, call ${TOOL.register} with a name and a one-line task.`;
  }
  return `agent-hub: this session is not registered. Before editing, call ${TOOL.register} with your name (${own ? `\`${own}\`, ` : ''}your session name) and a one-line task.`;
}

function registerNudge(call: ClaudeHookCall<SessionStartPayload>): string {
  const note = joinNote(call);
  return call.ctx ? liveHere(call.ctx, note) : note;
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
  const text = call.ctx && call.session ? reorient(call.ctx, call.session.agent, call.payload) : registerNudge(call);
  return text ? addContext('SessionStart', capped(text)) : null;
}

/** The orientation, under the name the session has now: another conversation in the same window can have another one. */
function reorient(ctx: HubContext, agent: AgentRow, payload: SessionStartPayload): string {
  followTitle(ctx, agent, payload);
  // Read again even when nothing was renamed here: the start-doorbell runs beside this hook and may have been first.
  return orientation(ctx, getAgent(ctx.db(), agent.session_id) ?? agent, payload.source);
}
