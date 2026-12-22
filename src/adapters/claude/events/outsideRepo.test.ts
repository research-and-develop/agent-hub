/**
 * P4: a Claude Code session outside any repo (project NULL, worktree = its
 * folder) works end to end: it registers, is listed, gets the in-turn digest
 * (H2), the turn-end hold (H3) and the doorbell, and its hooks never touch
 * git. Its path claims are refused in `core/claims/projectScope.test.ts`.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { findSessionByHarness } from '../../../core/agents/harness';
import { endSession, STALE_AFTER_MS } from '../../../core/agents/liveness';
import { listAgents } from '../../../core/agents/list';
import { registerAgent } from '../../../core/agents/register';
import type { HubContext } from '../../../core/context';
import type { HubError } from '../../../core/errors';
import { replyToMessage, sendMessage } from '../../../core/messages/send';
import { requireSession, startSession } from '../../../core/session';
import { EpochMs, HarnessVersion, Pid, RegisterInput, ReplyInput, SendMessageInput, type SessionId } from '../../../core/schemas';
import { sharedHub, type TestContextOptions } from '../../../core/testContext';
import { ClaudePayload } from '../payloads';
import { doorbellKit } from './doorbellKit';
import type { ClaudeHookCall } from './index';
import { inTurn } from './inTurn';
import { stop } from './stop';

let hub = sharedHub();
const dead = new Set<number>();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
  dead.clear();
});

const isPidAlive = (p: number) => !dead.has(p);
const FOLDER = 'C:\\Users\\me\\scratch';
const OUTSIDE = { project: null, cwd: FOLDER } as const;
const CLAUDE = Pid.parse(777);

type Opts = Omit<TestContextOptions, 'dbPath' | 'clock'>;

/** An MCP server in Claude process `claude`. */
function server(claude: Pid, opts: Opts = {}): HubContext {
  const ctx = hub.agent({ isPidAlive, ...opts });
  ctx.session.clientKind = 'claude-code';
  ctx.session.harness = { kind: 'claude-code', pid: claude, version: HarnessVersion.parse('2.1.353') };
  return ctx;
}
const register = (ctx: HubContext, name: string) => registerAgent(ctx, RegisterInput.parse({ name, task: `${name}'s task` })).agent;
const sid = (ctx: HubContext): SessionId => {
  if (!ctx.session.id) throw new Error('not registered');
  return ctx.session.id;
};

/** A hook process of Claude process CLAUDE, outside the repo too; the session looked up as dispatch does. */
function hookCall<P extends ClaudePayload>(payload: P) {
  const ctx = hub.agent({ isPidAlive, ...OUTSIDE });
  const call: ClaudeHookCall<P> = { payload, ctx, noHub: null, env: {}, session: findSessionByHarness(ctx, 'claude-code', CLAUDE), harnessPid: CLAUDE };
  return { call, ctx };
}

function setup() {
  const mcp = server(CLAUDE, OUTSIDE);
  const me = register(mcp, 'loner');
  const asker = hub.agent({ isPidAlive, project: 'D:\\dev\\x' });
  register(asker, 'asker');
  const ask = (body: string) => sendMessage(asker, SendMessageInput.parse({ to: 'loner', kind: 'question', body })).messageId;
  return { mcp, me, asker, ask };
}

describe('registration outside a repo', () => {
  it('stores no project, the folder as worktree, no branch or head', () => {
    const { me } = setup();
    expect(me).toMatchObject({ project: null, worktree: FOLDER, branch: null, head_sha: null, harness_pid: 777 });
  });

  it('is listed under "(no repo)" for a repo agent and as "(you)" for itself', () => {
    const { mcp, asker } = setup();
    expect(listAgents(asker).otherProjects).toEqual(["loner — (no repo) — loner's task"]);
    expect(listAgents(mcp)).toMatchObject({ project: null, agents: [], otherProjects: ["loner (you) — (no repo) — loner's task", "asker — x — asker's task"] });
  });

  it('AGENT_HUB_NAME registers it at start, linked to its Claude process', () => {
    const mcp = server(CLAUDE, { ...OUTSIDE, env: { AGENT_HUB_NAME: 'loner' } });
    startSession(mcp);
    expect(findSessionByHarness(hub.agent(), 'claude-code', CLAUDE)?.agent).toMatchObject({ name: 'loner', project: null, worktree: FOLDER });
  });

  it('a session ended by a sweep is revived with no project, under its name', () => {
    const { mcp, asker } = setup();
    const before = sid(mcp);
    hub.clock.advance(STALE_AFTER_MS + 1);
    endSession(asker.db(), before, EpochMs.parse(hub.clock.t));
    expect(requireSession(mcp)).toMatchObject({ session_id: before, name: 'loner', project: null, ended_at: null });
  });

  it('asks and replies across the repo boundary, both ways', () => {
    const { mcp, asker, ask } = setup();
    const q = ask('Is port 5173 yours?');
    const r = replyToMessage(mcp, ReplyInput.parse({ to: q, body: 'yes' }));
    expect(r.messageId).toBeTruthy();
    const back = sendMessage(mcp, SendMessageInput.parse({ to: 'asker', kind: 'notice', body: 'done', about: 'res:port/5173' }));
    expect(back.messageId).toBeTruthy();
    expect(() => sendMessage(mcp, SendMessageInput.parse({ to: 'asker', kind: 'notice', body: 'x', about: 'src/a.ts' }))).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }) as HubError,
    );
    expect(asker.calls.gitContext).toBe(1); // its own registration only
  });
});

describe('delivery to a session outside a repo', () => {
  it('H2: the in-turn digest shows the question, and the hook never touches git', () => {
    const { ask } = setup();
    ask('Is the lock yours?');
    const { call, ctx } = hookCall(ClaudePayload.parse({ hook_event_name: 'PostToolUse', cwd: FOLDER, tool_name: 'Bash' }));
    if (call.payload.hook_event_name !== 'PostToolUse') throw new Error('PostToolUse expected');
    const out = inTurn(call as ClaudeHookCall<typeof call.payload>) as { hookSpecificOutput: { additionalContext: string } } | null;
    expect(out?.hookSpecificOutput.additionalContext).toMatch(/^agent-hub: 1 new message for you \(1 question waiting on you\):\n- question "Is the lock yours\?" from agent `asker`/);
    expect(ctx.calls).toEqual({ gitContext: 0, findGitDirs: 0, findProject: 0 });
  });

  it('H3: the turn-end hook holds once for the open question, and never touches git', () => {
    const { ask } = setup();
    ask('Is the lock yours?');
    const { call, ctx } = hookCall(ClaudePayload.parse({ hook_event_name: 'Stop', cwd: FOLDER, stop_hook_active: false }));
    if (call.payload.hook_event_name !== 'Stop') throw new Error('Stop expected');
    const out = stop(call as ClaudeHookCall<typeof call.payload>) as { decision: string; reason: string } | null;
    expect(out?.decision).toBe('block');
    expect(out?.reason).toContain('Is the lock yours?');
    expect(ctx.calls).toEqual({ gitContext: 0, findGitDirs: 0, findProject: 0 });
  });

  it('the doorbell wakes it for a question from a repo agent', async () => {
    const k = doorbellKit(hub, '2.1.353', OUTSIDE);
    const bell = k.agent(OUTSIDE);
    const d = k.start({ ctx: bell });
    await d.step();
    k.ask('Is the lock yours?');
    await d.step();
    expect(d.done).toBe(true);
    expect(d.result).toMatchObject({ wake: expect.stringContaining('You are registered as `worker`.') as string });
    expect(bell.calls.gitContext).toBe(0);
  });
});

describe('Claude processes in different projects', () => {
  it('each hook finds its own session through its Claude pid', () => {
    const x = register(server(Pid.parse(701), { project: 'D:\\dev\\x' }), 'x-agent');
    const y = register(server(Pid.parse(702), { project: 'D:\\dev\\y' }), 'y-agent');
    const n = register(server(Pid.parse(703), OUTSIDE), 'n-agent');
    const hook = hub.agent({ isPidAlive, ...OUTSIDE });
    expect(findSessionByHarness(hook, 'claude-code', Pid.parse(701))?.agent.session_id).toBe(x.session_id);
    expect(findSessionByHarness(hook, 'claude-code', Pid.parse(702))?.agent.session_id).toBe(y.session_id);
    expect(findSessionByHarness(hook, 'claude-code', Pid.parse(703))?.agent.session_id).toBe(n.session_id);
  });

  it('one name per machine: a second project cannot take a live name', () => {
    register(server(Pid.parse(701), { project: 'D:\\dev\\x' }), 'worker');
    expect(() => register(server(Pid.parse(702), OUTSIDE), 'worker')).toThrow(expect.objectContaining({ code: 'CONFLICT' }) as HubError);
  });
});
