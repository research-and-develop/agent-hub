import { afterEach, describe, expect, it } from 'vitest';

import { findSessionByHarness } from '../../../core/agents/harness';
import { registerAgent } from '../../../core/agents/register';
import { claimTarget } from '../../../core/claims/claim';
import type { HubContext } from '../../../core/context';
import { advanceCursor, readCursor } from '../../../core/messages/cursors';
import { sendMessage } from '../../../core/messages/send';
import { ClaimInput, HarnessVersion, MessageSeq, Pid, RegisterInput, SendMessageInput } from '../../../core/schemas';
import { requireSession } from '../../../core/session';
import { sharedHub } from '../../../core/testContext';
import { TOOL } from '../../../core/toolNames';
import { SessionStartPayload } from '../payloads';
import type { ClaudeHookCall } from './index';
import { SESSION_START_MAX } from '../../shared/orient';
import { sessionStart } from './sessionStart';

let hub = sharedHub();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
});

const CLAUDE = Pid.parse(777);

function claudeSession(name: string, task = 'splitting listForApiFeed.ts') {
  const mcp = hub.agent();
  mcp.session.clientKind = 'claude-code';
  mcp.session.harness = { kind: 'claude-code', pid: CLAUDE, version: HarnessVersion.parse('2.1.352') };
  const agent = registerAgent(mcp, RegisterInput.parse({ name, task })).agent;
  return { mcp, agent };
}

function run(source: string, opts: { env?: NodeJS.ProcessEnv; noHub?: ClaudeHookCall['noHub']; schema?: ClaudeHookCall['schema']; hook?: HubContext; title?: string } = {}) {
  const ctx = opts.noHub ? null : (opts.hook ?? hub.agent());
  const call: ClaudeHookCall<SessionStartPayload> = {
    payload: SessionStartPayload.parse({ hook_event_name: 'SessionStart', cwd: 'C:\\work\\repo', source, session_title: opts.title }),
    ctx,
    noHub: opts.noHub ?? null,
    ...(opts.schema ? { schema: opts.schema } : {}),
    env: opts.env ?? {},
    session: ctx ? findSessionByHarness(ctx, 'claude-code', CLAUDE) : null,
    harnessPid: CLAUDE,
  };
  const out = sessionStart(call) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } } | null;
  return out?.hookSpecificOutput.additionalContext ?? null;
}

describe('H1 SessionStart: re-orient a registered session', () => {
  it.each(['startup', 'resume', 'clear', 'compact', 'fork'])('%s → name, task, each claim, inbox summary', (source) => {
    const { mcp } = claudeSession('public-api');
    claimTarget(mcp, ClaimInput.parse({ target: 'src/a.ts', reason: 'x' }));
    hub.clock.advance(1_000); // claims are listed oldest first
    claimTarget(mcp, ClaimInput.parse({ target: 'res:db/sales', reason: 'x' }));
    const asker = hub.agent();
    registerAgent(asker, RegisterInput.parse({ name: 'asker', task: 't' }));
    sendMessage(asker, SendMessageInput.parse({ to: 'public-api', kind: 'question', body: 'Yours?' }));
    sendMessage(asker, SendMessageInput.parse({ to: 'public-api', kind: 'notice', body: 'fyi' }));
    const text = run(source) ?? '';
    expect(text).toBe(
      'agent-hub: you are `public-api` (task: "splitting listForApiFeed.ts"), holding src/a.ts, res:db/sales. ' +
        'Inbox: 2 unread messages (1 question waiting on you); call hub_inbox.',
    );
    expect(text.length).toBeLessThanOrEqual(SESSION_START_MAX);
  });

  it('a default-named session: its name, and how to rename and describe its task', () => {
    const mcp = hub.agent({ defaultNames: true });
    mcp.session.clientKind = 'claude-code';
    mcp.session.harness = { kind: 'claude-code', pid: CLAUDE, version: HarnessVersion.parse('2.1.353') };
    requireSession(mcp);
    expect(run('startup')).toBe(
      'agent-hub: you are `repo-1`, a default name, holding no claims. Inbox: nothing unread. To rename yourself and say what you work on, call hub_register with a name and a one-line task.',
    );
  });

  it('nothing held, nothing unread', () => {
    claudeSession('quiet');
    expect(run('compact')).toBe('agent-hub: you are `quiet` (task: "splitting listForApiFeed.ts"), holding no claims. Inbox: nothing unread.');
  });

  it('more than 5 claims → the first 5, then "+N more"', () => {
    const { mcp } = claudeSession('busy');
    for (let i = 1; i <= 7; i++) {
      claimTarget(mcp, ClaimInput.parse({ target: `src/f${i}.ts`, reason: 'x' }));
      hub.clock.advance(1_000);
    }
    expect(run('resume')).toContain('holding src/f1.ts, src/f2.ts, src/f3.ts, src/f4.ts, src/f5.ts +2 more.');
  });

  it('stays under 600 characters at the worst case', () => {
    const { mcp } = claudeSession('a'.repeat(48), 't'.repeat(200));
    for (let i = 1; i <= 9; i++) claimTarget(mcp, ClaimInput.parse({ target: `src/${'d'.repeat(80)}/${i}.ts#${'s'.repeat(60)}`, reason: 'x' }));
    const asker = hub.agent();
    registerAgent(asker, RegisterInput.parse({ name: 'asker', task: 't' }));
    for (let i = 0; i < 30; i++) sendMessage(asker, SendMessageInput.parse({ to: 'a'.repeat(48), kind: 'question', body: `q${i}` }));
    expect([...(run('compact') ?? '')].length).toBeLessThanOrEqual(SESSION_START_MAX);
  });

  it.each([
    ['clear', true],
    ['compact', true],
    ['resume', true],
    ['startup', false],
    ['fork', false],
  ])('%s rewinds nudged_upto to just before the oldest unread: %s', (source, rewinds) => {
    const { agent } = claudeSession('w');
    const asker = hub.agent();
    registerAgent(asker, RegisterInput.parse({ name: 'asker', task: 't' }));
    sendMessage(asker, SendMessageInput.parse({ to: 'w', kind: 'notice', body: 'old' }));
    const db = asker.db();
    const oldest = MessageSeq.parse((db.prepare('SELECT max(rowid) AS s FROM messages').get() as { s: number }).s);
    expect(advanceCursor(db, agent.session_id, 'nudged_upto', MessageSeq.parse(0), MessageSeq.parse(oldest + 10))).toBe(true);
    run(source);
    expect(readCursor(db, agent.session_id, 'nudged_upto')).toBe(rewinds ? oldest - 1 : oldest + 10);
  });
});

describe('H1 SessionStart: a session with no row yet', () => {
  const OFF = { AGENT_HUB_AUTO_REGISTER: '0' };

  it('auto-registration on: a default name comes with the first hub reply, never "register first"', () => {
    const other = hub.agent();
    registerAgent(other, RegisterInput.parse({ name: 'fix', task: 'fixing <receivables>' }));
    const text = run('startup') ?? '';
    expect(text).toBe(
      'agent-hub gives this session a default name (`repo-<n>`) as it starts; your first hub tool reply shows it. ' +
        'To use your own name and say what you work on, call hub_register with a name and a one-line task. ' +
        'Live here: `fix` ("fixing &lt;receivables>").',
    );
    expect(text).not.toMatch(/you are|first,|before editing/i);
  });

  it('a live agent that gave no task is listed by its name alone', () => {
    requireSession(hub.agent({ defaultNames: true }));
    expect(run('startup')).toMatch(/ Live here: `repo-1`\.$/);
  });

  it('auto-registration off: register before editing', () => {
    expect(run('startup', { env: OFF })).toBe(
      'agent-hub: this session is not registered. Before editing, call hub_register with your name (your session name) and a one-line task. Live here: no other agents.',
    );
  });

  it('AGENT_HUB_NAME set: that name comes with the first hub reply, never "you are registered"', () => {
    const text = run('startup', { env: { AGENT_HUB_NAME: 'Public-API', ...OFF } }) ?? '';
    expect(text).toBe(
      'agent-hub registers you as `public-api` (AGENT_HUB_NAME) as it starts; your first hub tool reply confirms it. ' +
        'Call hub_register with that name and a one-line task to say what you work on; if the name is taken, with another one. Live here: no other agents.',
    );
  });

  it('a session named in Claude Code: that name comes with the first hub reply', () => {
    expect(run('startup', { title: 'Fix the login bug!' })).toBe(
      "agent-hub registers you as `fix-the-login-bug`, this session's name in Claude Code, as it starts; your first hub tool reply confirms it. " +
        'Call hub_register with that name and a one-line task to say what you work on. Live here: no other agents.',
    );
  });

  it('…with a number when another live session has it; one that is gone does not count', () => {
    const other = hub.agent();
    registerAgent(other, RegisterInput.parse({ name: 'api', task: 't' }));
    expect(run('startup', { title: 'api' })).toContain("registers you as `api-<n>` (another live session is called `api`), this session's name in Claude Code");
    expect(run('startup', { title: 'api', hook: hub.agent({ isPidAlive: (p) => p !== other.pid }) })).toContain('registers you as `api`, this session');
  });

  it.each([
    ['auto-registration off: the name to register with', { env: OFF, title: 'My Window' }, 'call hub_register with your name (`my-window`, your session name) and'],
    ['AGENT_HUB_NAME wins over it', { env: { AGENT_HUB_NAME: 'api' }, title: 'My Window' }, 'registers you as `api` (AGENT_HUB_NAME)'],
    ['a name the hub can’t use: a default one, as without a name', { title: 'Преглед' }, 'gives this session a default name (`repo-<n>`)'],
  ])('…%s', (_what, opts, text) => {
    expect(run('startup', opts)).toContain(text);
  });

  it('outside a repo the default name comes from the folder', () => {
    expect(run('startup', { hook: hub.agent({ project: null, cwd: 'C:\\Users\\me\\scratch' }) })).toContain('a default name (`scratch-<n>`)');
  });

  it("live here: this project's agents, then a count of the others", () => {
    registerAgent(hub.agent(), RegisterInput.parse({ name: 'mine', task: 't' }));
    for (const [name, project] of [['a', 'D:\\dev\\x'], ['b', 'D:\\dev\\y'], ['c', null]] as const) {
      registerAgent(hub.agent({ project }), RegisterInput.parse({ name, task: 't' }));
    }
    expect(run('startup')).toContain('Live here: `mine` ("t"); 3 more elsewhere (hub_list_agents).');
    registerAgent(hub.agent({ project: 'D:\\dev\\x' }), RegisterInput.parse({ name: 'd', task: 't' }));
    expect(run('startup', { hook: hub.agent({ project: 'D:\\dev\\z' }) })).toContain('Live here: no other agents; 5 more elsewhere (hub_list_agents).');
  });

  it('30 agents in 5 projects stay under 600 characters', () => {
    for (let i = 0; i < 30; i++) {
      const project = i % 5 === 0 ? undefined : `D:\\dev\\p${i % 5}`;
      registerAgent(hub.agent(project ? { project } : {}), RegisterInput.parse({ name: `${'n'.repeat(44)}-${i}`, task: 't'.repeat(200) }));
    }
    const text = run('startup') ?? '';
    expect([...text].length).toBeLessThanOrEqual(SESSION_START_MAX);
    expect(text).toMatch(/\+\d+ more; 24 more elsewhere \(hub_list_agents\)\.$/); // fewer names, never a cut count
  });

  it('names tools only through TOOL and forbids nothing', () => {
    for (const env of [{}, OFF, { AGENT_HUB_NAME: 'x' }]) {
      const text = run('startup', { env }) ?? '';
      expect(text).not.toMatch(/do not use|never use|instead of SendMessage|forbidden/i);
      for (const [name] of text.matchAll(/hub_\w+/g)) expect(Object.values(TOOL) as string[]).toContain(name);
    }
  });

  it('the note stays under 600 characters with many long-named live agents: fewer names, no cut', () => {
    for (let i = 0; i < 7; i++) {
      registerAgent(hub.agent(), RegisterInput.parse({ name: `${'n'.repeat(46)}-${i}`, task: 't'.repeat(200) }));
    }
    const text = run('startup', { env: { AGENT_HUB_NAME: 'x'.repeat(48) } }) ?? '';
    expect([...text].length).toBeLessThanOrEqual(SESSION_START_MAX);
    expect(text).toMatch(/ \+\d+ more\.$/);
  });

  it('a dead or stale agent is not listed as live', () => {
    const dead = hub.agent({ isPidAlive: () => true });
    registerAgent(dead, RegisterInput.parse({ name: 'gone', task: 't' }));
    expect(run('startup', { hook: hub.agent({ isPidAlive: (p) => p !== dead.pid }) })).toContain('Live here: no other agents.');
  });

  it('no hub file yet: how it joins, without a name preview or a live list', () => {
    expect(run('startup', { noHub: 'missing' })).toBe(
      'agent-hub gives this session a default name as it starts; your first hub tool reply shows it. To use your own name and say what you work on, call hub_register with a name and a one-line task.',
    );
    expect(run('startup', { noHub: 'missing', env: OFF })).toBe(
      'agent-hub: this session is not registered. Before editing, call hub_register with your name (your session name) and a one-line task.',
    );
  });

  it.each([
    ['older file', { found: 3, known: 4 }, 'Run `hub status`'],
    ['newer file', { found: 5, known: 4 }, 'rebuild it'],
  ])('another schema version (%s): says hooks are off and how to fix it', (_name, schema, fix) => {
    const text = run('startup', { noHub: 'schema', schema }) ?? '';
    expect(text).toContain(`schema v${schema.found}, and this build knows v${schema.known}`);
    expect(text).toContain(fix);
    expect(text).toContain('restart this session');
    expect([...text].length).toBeLessThanOrEqual(SESSION_START_MAX);
  });
});
