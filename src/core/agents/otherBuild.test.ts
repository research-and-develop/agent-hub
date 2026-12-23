/** Which sessions `hub status` says to restart after a rebuild. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { serverBuildOf } from '../build';
import { AgentName, RegisterInput, ServerBuild } from '../schemas';
import { requireSession } from '../session';
import { sharedHub } from '../testContext';
import { sessionsOnOtherBuild } from './otherBuild';
import { registerAgent } from './register';

const OLD = ServerBuild.parse('aaaaaaaaaaaa');
const NEW = ServerBuild.parse('bbbbbbbbbbbb');
const hub = sharedHub();
afterEach(() => hub.cleanup());

const join = (name: string, opts: Parameters<typeof hub.agent>[0] = {}) => {
  const ctx = hub.agent(opts);
  registerAgent(ctx, RegisterInput.parse({ name, task: 't' }));
  return ctx;
};

describe('sessionsOnOtherBuild', () => {
  it('names live sessions on another or an unknown build, not those on this one', () => {
    join('current', { serverBuild: NEW });
    join('older', { serverBuild: OLD, project: 'D:\\dev\\shop' });
    join('unrecorded', { project: null });
    const cli = hub.agent();
    expect(sessionsOnOtherBuild(cli, NEW).sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: AgentName.parse('older'), project: 'shop', build: OLD },
      { name: AgentName.parse('unrecorded'), project: null, build: null },
    ]);
  });

  it('leaves out a session whose process is gone', () => {
    const dead = join('dead', { serverBuild: OLD });
    const cli = hub.agent({ isPidAlive: (pid) => pid !== dead.pid });
    hub.clock.advance(10 * 60_000);
    expect(sessionsOnOtherBuild(cli, NEW)).toEqual([]);
  });

  it('a row records the build of the process that holds it now', () => {
    const ctx = join('mine', { serverBuild: NEW });
    // The row as an earlier process left it, ended by a sweep; the revive writes ours.
    ctx.db().prepare('UPDATE agents SET server_build = ?, ended_at = heartbeat_at').run(OLD);
    expect(requireSession(ctx).server_build).toBe(NEW);
  });
});

describe('serverBuildOf', () => {
  it('is the same for the same content, another for a change, null for no file', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-build-'));
    try {
      const [a, b, c] = ['a.js', 'b.js', 'c.js'].map((n) => path.join(dir, n)) as [string, string, string];
      writeFileSync(a, 'one');
      writeFileSync(b, 'one');
      writeFileSync(c, 'two');
      expect(serverBuildOf(a)).toBe(serverBuildOf(b));
      expect(serverBuildOf(a)).not.toBe(serverBuildOf(c));
      expect(serverBuildOf(path.join(dir, 'none.js'))).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
