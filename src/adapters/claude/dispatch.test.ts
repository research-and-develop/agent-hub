import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerAgent } from '../../core/agents/register';
import type { HubContext } from '../../core/context';
import { openForHook } from '../../core/db/open';
import { createLogger } from '../../core/log';
import { AbsolutePath, HarnessVersion, Pid, RegisterInput } from '../../core/schemas';
import { sharedHub } from '../../core/testContext';
import type { HookDeps } from '../hook';
import { claudeHook } from './dispatch';
import type { ClaudeHookCall } from './events';

const calls = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock('./events', () => ({
  handleClaudeEvent: (call: unknown) => {
    calls.list.push(call);
    return null;
  },
}));

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', '2.1.352');
const payload = (name: string, over: Record<string, unknown> = {}) => ({
  ...(JSON.parse(readFileSync(path.join(FIXTURES, `${name}.json`), 'utf8')) as object),
  ...over,
});

let hub = sharedHub();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
  calls.list = [];
});

function registered(version: string | null = '2.1.352') {
  const mcp = hub.agent();
  mcp.session.clientKind = 'claude-code';
  mcp.session.harness = { kind: 'claude-code', pid: Pid.parse(777), version: version === null ? null : HarnessVersion.parse(version) };
  return registerAgent(mcp, RegisterInput.parse({ name: 'worker', task: 't' })).agent;
}

function deps(env: NodeJS.ProcessEnv = { CLAUDE_PID: '777' }, open = true) {
  const opened: HubContext[] = [];
  const closed: HubContext[] = [];
  const d: HookDeps = {
    env,
    ppid: Pid.parse(1),
    log: createLogger('t', { level: 'silent' }),
    openContext: (cwd: AbsolutePath) => {
      const ctx = hub.agent({ open: open ? openForHook : () => null });
      expect(cwd).toBe('C:\\work\\repo');
      opened.push(ctx);
      const close = ctx.close.bind(ctx);
      ctx.close = () => {
        closed.push(ctx);
        close();
      };
      return ctx;
    },
  };
  return { d, opened, closed };
}
const lastCall = () => calls.list.at(-1) as ClaudeHookCall;
const row = () => hub.agent().db().prepare("SELECT hook_seen_at AS seen, delivery FROM agents WHERE name = 'worker'").get();

describe('claudeHook dispatch', () => {
  it('a registered session: found by CLAUDE_PID, hooks recorded, delivery raised to the version capability', () => {
    registered();
    claudeHook('post-tool-use', payload('post-tool-use.bash'), deps().d);
    expect(lastCall()).toMatchObject({ harnessPid: 777, session: { state: 'live', agent: { name: 'worker' } } });
    expect(lastCall().ctx).not.toBeNull();
    expect(row()).toEqual({ seen: hub.clock.t, delivery: 'turn-end' });
  });

  it('an unverified Claude version records the hook but stays pull', () => {
    registered('2.1.300');
    claudeHook('stop', payload('stop'), deps().d);
    expect(row()).toEqual({ seen: hub.clock.t, delivery: 'pull' });
  });

  it('another Claude process (unregistered): session null, nothing written', () => {
    registered();
    claudeHook('stop', payload('stop'), deps({ CLAUDE_PID: '778' }).d);
    expect(lastCall()).toMatchObject({ session: null, harnessPid: 778 });
    expect(row()).toEqual({ seen: null, delivery: 'pull' });
  });

  it('no usable hub: ctx and session null, the handler still runs (it may nudge)', () => {
    claudeHook('session-start', payload('session-start.startup'), deps(undefined, false).d);
    expect(lastCall()).toMatchObject({ ctx: null, session: null, noHub: 'missing' });
  });

  it('a busy hub loses only the hook record, not the event', () => {
    registered();
    const holder = hub.agent();
    holder.db().exec('BEGIN IMMEDIATE');
    try {
      claudeHook('stop', payload('stop'), deps().d);
    } finally {
      holder.db().exec('ROLLBACK');
    }
    expect(lastCall()).toMatchObject({ session: { agent: { name: 'worker' } } });
    expect(row()).toEqual({ seen: null, delivery: 'pull' });
  });

  it('passes subagent payloads through with agent_id, and closes the context', () => {
    registered();
    const { d, opened, closed } = deps();
    claudeHook('post-tool-use', payload('post-tool-use.edit', { agent_id: 'sub-1' }), d);
    expect(lastCall().payload).toMatchObject({ hook_event_name: 'PostToolUse', tool_name: 'Edit', agent_id: 'sub-1' });
    expect(closed).toEqual(opened);
    expect(opened).toHaveLength(1);
  });

  it.each([
    ['unknown event', 'pre-compact', payload('stop')],
    ['payload of another event', 'stop', payload('session-start.startup')],
    ['missing cwd', 'stop', { hook_event_name: 'Stop' }],
  ])('%s → null without opening the hub', (_name, event, input) => {
    const { d, opened } = deps();
    expect(claudeHook(event, input, d)).toBeNull();
    expect(opened).toEqual([]);
    expect(calls.list).toEqual([]);
  });
});
