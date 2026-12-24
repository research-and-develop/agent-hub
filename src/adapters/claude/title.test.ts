/** A session's name in Claude Code and its hub name, through the hooks that carry it. */
import { afterEach, describe, expect, it } from 'vitest';

import { findSessionByHarness } from '../../core/agents/harness';
import { endSession } from '../../core/agents/liveness';
import { getAgent } from '../../core/agents/queries';
import { registerAgent } from '../../core/agents/register';
import { sendMessage } from '../../core/messages/send';
import { AgentName, EpochMs, HarnessVersion, Pid, RegisterInput, SendMessageInput } from '../../core/schemas';
import { startSession } from '../../core/session';
import { sharedHub } from '../../core/testContext';
import { setsTitles } from './capabilities';
import { handleClaudeEvent } from './events';
import { ClaudePayload } from './payloads';
import { renamedText } from './title';

let hub = sharedHub();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
});

/** A Claude Code window: its MCP server's session, and its hooks, each a process of its own. */
function window(claude: number, version = '2.1.358') {
  const pid = Pid.parse(claude);
  const mcp = hub.agent({ defaultNames: true, project: 'D:\\dev\\x' });
  mcp.session.clientKind = 'claude-code';
  mcp.session.harness = { kind: 'claude-code', pid, version: HarnessVersion.parse(version) };
  startSession(mcp);
  const fire = (event: string, over: Record<string, unknown> = {}) => {
    const ctx = hub.agent({ project: 'D:\\dev\\x' });
    ctx.db().exec('PRAGMA busy_timeout = 0'); // a locked hub fails at once
    const payload = ClaudePayload.parse({ hook_event_name: event, cwd: 'C:\\work\\x', ...over });
    const out = handleClaudeEvent({ payload, ctx, noHub: null, env: {}, session: findSessionByHarness(ctx, 'claude-code', pid), harnessPid: pid });
    return (out as { hookSpecificOutput: Record<string, string> } | null)?.hookSpecificOutput ?? null;
  };
  const row = () => {
    const agent = mcp.session.id && getAgent(mcp.db(), mcp.session.id);
    if (!agent) throw new Error('not joined');
    return agent;
  };
  return {
    mcp,
    row,
    prompt: (session_title?: unknown, over: Record<string, unknown> = {}) => fire('UserPromptSubmit', { ...(session_title === undefined ? {} : { session_title }), ...over }),
    start: (source: string, session_title?: string) => fire('SessionStart', { source, ...(session_title === undefined ? {} : { session_title }) }),
    tool: (over: Record<string, unknown>) => fire('PostToolUse', { tool_name: 'Bash', ...over }),
    register: (name: string, task = 'a task') => registerAgent(mcp, RegisterInput.parse({ name, task })),
    ask: (to: string, body: string) => sendMessage(mcp, SendMessageInput.parse({ to, kind: 'question', body })),
    end: () => endSession(mcp.db(), row().session_id, EpochMs.parse(hub.clock.t)),
  };
}

describe('a prompt tells the hub what the session is called', () => {
  it('the hub name follows, and the agent is told once', () => {
    const w = window(701);
    expect(w.prompt('Fix the login bug!')).toEqual({
      hookEventName: 'UserPromptSubmit',
      additionalContext: "agent-hub: other agents know you as `fix-the-login-bug` now, this session's name in Claude Code. Messages to `x-1` still reach you.",
    });
    expect(w.row().name).toBe('fix-the-login-bug');
    expect(w.prompt('Fix the login bug!')).toBeNull();
  });

  it('the notice and new messages come together, questions that followed the name included', () => {
    const [asker, old] = [window(701), window(702)];
    old.prompt('api');
    asker.ask('api', 'Is the lock yours?');
    old.end();
    const resumed = window(703);
    const text = resumed.prompt('api')?.additionalContext ?? '';
    expect(text).toMatch(/^agent-hub: other agents know you as `api` now/);
    expect(text).toContain('\nagent-hub: 1 new message for you (1 question waiting on you):\n- question "Is the lock yours?"');
  });

  it.each([[undefined], [''], ['  '], [null], [5]])('session_title %j counts as none', (title) => {
    const w = window(701);
    expect(w.prompt(title)).toBeNull();
    expect(w.row().name).toBe('x-1');
  });

  it('a tool call or a subagent’s prompt changes nothing', () => {
    const w = window(701);
    expect(w.tool({ session_title: 'My Window' })).toBeNull();
    expect(w.prompt('My Window', { agent_id: 'sub-1' })).toBeNull();
    expect(w.row().name).toBe('x-1');
  });

  it('a busy hub leaves it to the next prompt, and the rest of the hook still works', () => {
    const [w, asker] = [window(701), window(702)];
    asker.ask('x-1', 'there?');
    const holder = hub.agent().db();
    holder.exec('BEGIN IMMEDIATE');
    try {
      expect(() => w.prompt('My Window')).toThrow(/locked/); // the digest needs the lock too; the entry fails open
      expect(w.start('startup', 'My Window')?.additionalContext).toContain('you are `x-1`');
    } finally {
      holder.exec('ROLLBACK');
    }
    expect(w.prompt('My Window')?.additionalContext).toContain('`my-window`');
  });
});

describe('a name the agent picked shows in Claude Code', () => {
  it('from the next prompt on; nothing is said to the agent about it', () => {
    const w = window(701);
    w.register('billing');
    expect(w.prompt()).toEqual({ hookEventName: 'UserPromptSubmit', sessionTitle: 'billing' });
    expect(w.prompt('billing')).toBeNull();
  });

  it('together with new messages', () => {
    const [w, asker] = [window(701), window(702)];
    w.register('billing');
    asker.ask('billing', 'there?');
    expect(w.prompt()).toMatchObject({ sessionTitle: 'billing', additionalContext: expect.stringContaining('"there?"') as string });
  });

  it('not on a version nobody has seen take one, and never at a session start', () => {
    const old = window(701, '2.1.357');
    old.register('billing');
    expect(old.prompt()).toBeNull();
    const w = window(702);
    w.register('invoices');
    expect(w.start('clear')).not.toHaveProperty('sessionTitle');
  });

  it.each([
    ['2.1.358', true],
    ['2.2.0', true],
    ['2.1.357', false],
    ['latest', false],
    [null, false],
  ])('setsTitles(%s) = %s', (version, sets) => {
    expect(setsTitles(version === null ? null : HarnessVersion.parse(version))).toBe(sets);
  });
});

describe('a session start', () => {
  it('re-orients the agent under its new name', () => {
    const w = window(701);
    w.register('x-1', 'the api');
    expect(w.start('resume', 'My Window')?.additionalContext).toBe('agent-hub: you are `my-window` (task: "the api"), holding no claims. Inbox: nothing unread.');
  });

  it('/clear keeps the name; /clear <name> gives the new conversation a default one', () => {
    const w = window(701);
    w.prompt('My Window');
    expect(w.start('clear', 'My Window')?.additionalContext).toContain('you are `my-window`');
    expect(w.start('clear')?.additionalContext).toMatch(/you are `x-1`, a default name, .* To rename yourself/);
    expect(window(702).ask('my-window', 'still you?')).toMatchObject({ to: 'x-1' });
  });

  it('/clear <name> after the agent’s own pick: the new conversation starts without it', () => {
    const w = window(701);
    w.register('billing');
    w.prompt();
    w.prompt('billing');
    expect(w.start('clear', 'billing')?.additionalContext).toContain('you are `billing`');
    expect(w.start('clear')?.additionalContext).toContain('you are `x-1`, a default name');
  });

  it('an agent that kept its default name but gave its task is not asked again', () => {
    const w = window(701);
    w.register('x-1', 'the api');
    expect(w.start('compact')?.additionalContext).toBe('agent-hub: you are `x-1`, a default name (task: "the api"), holding no claims. Inbox: nothing unread.');
  });
});

describe('renamedText', () => {
  const name = (s: string) => AgentName.parse(s);
  it.each([
    [
      'another live session has the name',
      { from: name('x-1'), to: name('api-2'), base: name('api') },
      "agent-hub: other agents know you as `api-2` now, after this session's name in Claude Code; another live session is called `api`. Messages to `x-1` still reach you.",
    ],
    [
      'the name went away',
      { from: name('api'), to: name('x-1'), base: null },
      'agent-hub: this session has no name in Claude Code any more, so other agents know you as `x-1`, a default name. Messages to `api` still reach you. To take a name of your own, call hub_register with a name and a one-line task.',
    ],
  ])('%s', (_what, renamed, text) => {
    expect(renamedText(renamed)).toBe(text);
  });
});
