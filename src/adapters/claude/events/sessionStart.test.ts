import { afterEach, describe, expect, it } from 'vitest';

import { findSessionByHarness } from '../../../core/agents/harness';
import { registerAgent } from '../../../core/agents/register';
import { claimTarget } from '../../../core/claims/claim';
import type { HubContext } from '../../../core/context';
import { advanceCursor, readCursor } from '../../../core/messages/cursors';
import { sendMessage } from '../../../core/messages/send';
import { ClaimInput, HarnessVersion, MessageSeq, Pid, RegisterInput, SendMessageInput } from '../../../core/schemas';
import { sharedHub } from '../../../core/testContext';
import { SessionStartPayload } from '../payloads';
import type { ClaudeHookCall } from './index';
import { SESSION_START_MAX, sessionStart } from './sessionStart';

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

function run(source: string, opts: { env?: NodeJS.ProcessEnv; noHub?: ClaudeHookCall['noHub']; schema?: ClaudeHookCall['schema']; hook?: HubContext } = {}) {
  const ctx = opts.noHub ? null : (opts.hook ?? hub.agent());
  const call: ClaudeHookCall<SessionStartPayload> = {
    payload: SessionStartPayload.parse({ hook_event_name: 'SessionStart', cwd: 'C:\\work\\repo', source }),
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

describe('H1 SessionStart: nudge an unregistered session', () => {
  it('no session: register before editing, and who is live here (their tasks framed)', () => {
    const other = hub.agent();
    registerAgent(other, RegisterInput.parse({ name: 'fix', task: 'fixing <receivables>' }));
    const text = run('startup') ?? '';
    expect(text).toBe(
      'agent-hub: this session is not registered. Before editing, call hub_register with your name (your session name) and a one-line task. ' +
        'Live here: `fix` ("fixing &lt;receivables>").',
    );
    expect(text).not.toMatch(/you are/);
  });

  it('AGENT_HUB_NAME set but no row yet (the MCP server is still starting): never claims you are registered', () => {
    const text = run('startup', { env: { AGENT_HUB_NAME: 'Public-API' } }) ?? '';
    expect(text).toBe(
      'agent-hub should register you as `public-api` (AGENT_HUB_NAME). Call hub_register with name `public-api` and a one-line task before editing; that also fixes a name conflict. Live here: no other agents.',
    );
  });

  it('the nudge stays under 600 characters with many long-named live agents', () => {
    for (let i = 0; i < 7; i++) {
      registerAgent(hub.agent(), RegisterInput.parse({ name: `${'n'.repeat(46)}-${i}`, task: 't'.repeat(200) }));
    }
    const text = run('startup', { env: { AGENT_HUB_NAME: 'x'.repeat(48) } }) ?? '';
    expect([...text].length).toBe(SESSION_START_MAX);
    expect(text.endsWith('…')).toBe(true);
  });

  it('a dead or stale agent is not listed as live', () => {
    const dead = hub.agent({ isPidAlive: () => true });
    registerAgent(dead, RegisterInput.parse({ name: 'gone', task: 't' }));
    expect(run('startup', { hook: hub.agent({ isPidAlive: (p) => p !== dead.pid }) })).toContain('Live here: no other agents.');
  });

  it('no hub file yet: the nudge, without a live list', () => {
    expect(run('startup', { noHub: 'missing' })).toBe(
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
