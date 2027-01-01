import { afterEach, describe, expect, it } from 'vitest';

import { registerAgent } from '../core/agents/register';
import { claimTarget } from '../core/claims/claim';
import { sendMessage } from '../core/messages/send';
import { ClaimInput, Pid, RegisterInput, SendMessageInput } from '../core/schemas';
import { sharedHub } from '../core/testContext';
import { EXIT_ENDED, EXIT_TIMEOUT } from './commands/wait';
import { bufferIo } from './io';
import { main } from './main';

let hub = sharedHub();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
});

function agent(name: string, task = `${name} task`) {
  const ctx = hub.agent();
  registerAgent(ctx, RegisterInput.parse({ name, task }));
  return ctx;
}

async function hubCli(...argv: string[]) {
  return hubCliIn({}, ...argv);
}

async function hubCliIn(env: NodeJS.ProcessEnv, ...argv: string[]) {
  const io = bufferIo();
  const code = await main(argv, hub.agent({ env }), io);
  return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n') };
}

describe('hub wait', () => {
  it('prints the waking questions and exits 0', async () => {
    const a = agent('receivable-fix');
    agent('public-api');
    const waiting = hubCli('wait', '--agent', 'public-api', '--timeout', '5s', '--poll', '100ms');
    setTimeout(() => sendMessage(a, SendMessageInput.parse({ to: 'public-api', kind: 'question', body: 'Is the lock yours?' })), 50);
    const r = await waiting;
    expect(r.code).toBe(0);
    expect(r.out).toContain('agent-hub: 1 question waiting for public-api');
    expect(r.out).toContain('- from receivable-fix');
    expect(r.out).toContain('Is the lock yours?');
    expect(r.out).toContain('hub wait --agent public-api');
  });

  it('times out with exit 3, and exits 4 when the session ends', async () => {
    const b = agent('b');
    expect((await hubCli('wait', '--agent', 'b', '--timeout', '1s', '--poll', '100ms')).code).toBe(EXIT_TIMEOUT);
    const ending = hubCli('wait', '--agent', 'b', '--timeout', '5s', '--poll', '100ms');
    setTimeout(() => b.db().prepare('UPDATE agents SET ended_at = heartbeat_at').run(), 50);
    expect((await ending).code).toBe(EXIT_ENDED);
  });

  it.each([
    [['wait'], 'needs --agent'],
    [['wait', '--agent', 'Has Space'], 'Invalid --agent'],
    [['wait', '--agent', 'nobody'], 'No live agent is named "nobody"'],
    [['wait', '--agent', 'x', '--timeout', 'forever'], 'Invalid --timeout'],
  ])('%j fails with a reason', async (argv, message) => {
    agent('x');
    const r = await hubCli(...argv);
    expect(r.code).toBe(1);
    expect(r.err).toContain(message);
    expect(r.out).toBe('');
  });
});

describe('hub wait without --agent (inside Claude Code)', () => {
  function claudeAgent(name: string, claudePid: number) {
    const ctx = hub.agent();
    ctx.session.clientKind = 'claude-code';
    ctx.session.harness = { kind: 'claude-code', pid: Pid.parse(claudePid), version: null };
    registerAgent(ctx, RegisterInput.parse({ name, task: 't' }));
    return ctx;
  }

  it('finds its session from CLAUDE_PID, wakes, and says to restart it the same way', async () => {
    const a = agent('asker');
    claudeAgent('worker', 777);
    const waiting = hubCliIn({ CLAUDE_PID: '777' }, 'wait', '--timeout', '5s', '--poll', '100ms');
    setTimeout(() => sendMessage(a, SendMessageInput.parse({ to: 'worker', kind: 'question', body: 'Yours?' })), 50);
    const r = await waiting;
    expect(r.code).toBe(0);
    expect(r.out).toContain('1 question waiting for worker');
    expect(r.out).toContain('run "hub wait" in the background');
  });

  it('only a live session: none for this Claude process, or a recently ended one, is refused', async () => {
    const w = claudeAgent('worker', 777);
    const none = await hubCliIn({ CLAUDE_PID: '778' }, 'wait', '--timeout', '1s');
    expect([none.code, none.err]).toEqual([1, expect.stringContaining('No live agent-hub session belongs to this Claude Code process (CLAUDE_PID 778)')]);
    w.db().prepare('UPDATE agents SET ended_at = heartbeat_at').run(); // laptop sleep: ended, MCP process alive
    const ended = await hubCliIn({ CLAUDE_PID: '777' }, 'wait', '--timeout', '1s');
    expect([ended.code, ended.err]).toEqual([1, expect.stringContaining('No live agent-hub session')]);
  });
});

describe('hub agents / who-owns', () => {
  it('agents lists live sessions with their claims', async () => {
    const a = agent('public-api', 'splitting listForApiFeed.ts');
    claimTarget(a, ClaimInput.parse({ target: 'src/lib/', reason: 'refactor' }));
    const r = await hubCli('agents');
    expect(r.out).toContain('public-api  [other @ master');
    expect(r.out).toContain('splitting listForApiFeed.ts');
    expect(r.out).toContain('    claims src/lib/');
  });

  it('who-owns names the holder, or lists who to ask', async () => {
    const a = agent('public-api');
    claimTarget(a, ClaimInput.parse({ target: 'res:port/3543', reason: 'dev server' }));
    expect((await hubCli('who-owns', 'res:port/3543')).out).toContain('public-api claims res:port/3543 — "dev server"');
    const none = await hubCli('who-owns', 'src\\x.ts');
    expect(none.out).toContain('live: public-api');
    expect(none.out).toContain('Nobody has claimed src/x.ts');
    expect((await hubCli('who-owns')).code).toBe(1);
  });

  it('who-owns outside any repo: a path names the CLI command, a resource answers', async () => {
    const outside = async (...argv: string[]) => {
      const io = bufferIo();
      const code = await main(argv, hub.agent({ project: null }), io);
      return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n') };
    };
    const path = await outside('who-owns', 'src/x.ts');
    expect(path.code).toBe(1);
    expect(path.err).toContain('hub who-owns needs a git repository for path targets');
    expect((await outside('who-owns', 'res:port/1')).code).toBe(0);
  });
});

describe('hub agents', () => {
  it.each([
    ['claude-code', 'hub install claude'],
    ['codex', 'are they installed (hub install codex) and approved in Codex?'],
  ] as const)('says what to do about a %s session whose hooks never ran', async (kind, hint) => {
    const a = hub.agent();
    a.session.clientKind = kind;
    registerAgent(a, RegisterInput.parse({ name: 'quiet', task: 'editing' }));
    a.db().prepare('UPDATE agents SET started_at = started_at - 900000').run();
    expect((await hubCli('agents')).out).toContain(hint);
  });
});
