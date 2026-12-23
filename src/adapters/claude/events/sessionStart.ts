/**
 * H1 — SessionStart: re-orient a registered agent (after /clear, /compact or
 * resume its context lost who it is, what it holds and what waits for it),
 * or tell a session with no row yet how it joins.
 *
 * The hook can run before the MCP server is up (they start concurrently), so
 * with no row yet it never says "you are registered". When the server will
 * join by itself (AGENT_HUB_NAME, or a default name unless
 * AGENT_HUB_AUTO_REGISTER=0) it says the name comes with the first hub reply,
 * never "register first". Live agents: this project's, then a count of the
 * rest. Output stays under 600 characters.
 */
import { defaultName, defaultNameStem } from '../../../core/agents/defaultName';
import { looksLive } from '../../../core/agents/liveness';
import { listLiveAgents } from '../../../core/agents/queries';
import { autoRegisterFromEnv, type HubContext } from '../../../core/context';
import { sameProject } from '../../../core/project';
import { AgentName } from '../../../core/schemas';
import { TOOL } from '../../../core/toolNames';
import { cleanUntrusted } from '../../shared/framing';
import { LIST_MAX, SESSION_START_MAX, capped, listed, orientation } from '../../shared/orient';
import { addContext, type HookOutput } from '../output';
import type { SessionStartPayload } from '../payloads';
import type { ClaudeHookCall } from './index';

/** This project's live agents (as many as fit after `lead`), then a count of the rest. */
function liveHere(ctx: HubContext, lead: string): string {
  const now = ctx.now();
  const project = ctx.project();
  const live = listLiveAgents(ctx.db()).filter((a) => looksLive(a, now, ctx.isPidAlive));
  const here = live.filter((a) => sameProject(a.project, project)).map((a) => `\`${a.name}\` ("${cleanUntrusted(a.task, 60)}")`);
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

/** What a session with no row yet is told: how it will join, or that it must register. */
function joinNote(call: ClaudeHookCall<SessionStartPayload>): string {
  const name = AgentName.safeParse(call.env.AGENT_HUB_NAME?.trim() ?? '');
  if (name.success) {
    return `agent-hub registers you as \`${name.data}\` (AGENT_HUB_NAME) as it starts; your first hub tool reply confirms it. Call ${TOOL.register} with a name and a one-line task to say what you work on, or if the name is taken.`;
  }
  if (autoRegisterFromEnv(call.env).on) {
    const like = call.ctx ? ` (\`${defaultName(defaultNameStem(call.ctx.project(), call.ctx.cwd), 1).replace(/-1$/, '-<n>')}\`)` : '';
    return `agent-hub gives this session a default name${like} as it starts; your first hub tool reply shows it. To use your own name and say what you work on, call ${TOOL.register} with a name and a one-line task.`;
  }
  return `agent-hub: this session is not registered. Before editing, call ${TOOL.register} with your name (your session name) and a one-line task.`;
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
  const text = call.ctx && call.session ? orientation(call.ctx, call.session.agent, call.payload.source) : registerNudge(call);
  return text ? addContext('SessionStart', capped(text)) : null;
}
