/** P2: any live agent on the machine is addressable; paths and git stay inside one project. */
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it } from 'vitest';

import { registerAgent } from '../agents/register';
import type { HubContext } from '../context';
import type { HubError } from '../errors';
import type { GitPort } from '../git';
import { AskInput, EpochMs, RegisterInput, ReplyInput, SendMessageInput } from '../schemas';
import { TEST_HEAD, fakeGit, sharedHub } from '../testContext';
import { askQuestion } from './ask';
import { readInbox } from './inbox';
import { replyToMessage, sendMessage, UNKNOWN_NAME_LIST_MAX } from './send';
import { pendingWakes } from './wake';

let hub = sharedHub();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
});

const X = 'D:\\dev\\x';
const Y = 'D:\\dev\\y';

/** A git port that counts staleness lookups and reports 3 commits since. */
function countingGit(project: string | null) {
  const calls = { n: 0 };
  const base = fakeGit({ context: () => (project === null ? null : { worktree: project, branch: null, head: TEST_HEAD }) });
  const git: GitPort = {
    ...base,
    commitsTouchingSince: () => {
      calls.n++;
      return 3;
    },
  };
  return { git, calls };
}

function agent(name: string, project: string | null, git?: GitPort): HubContext {
  const ctx = hub.agent({ project, ...(git ? { git } : {}) });
  registerAgent(ctx, RegisterInput.parse({ name, task: `${name}'s task` }));
  return ctx;
}
const send = (ctx: HubContext, input: Record<string, unknown>) => sendMessage(ctx, SendMessageInput.parse({ kind: 'notice', body: 'hi', ...input }));

describe('across projects', () => {
  it('an ask is answered, and the recipient has it as a pending wake', async () => {
    const a = agent('a', X);
    const b = agent('b', Y);
    const asking = askQuestion(a, AskInput.parse({ to: 'b', body: 'Is port 5173 yours?', block: '5s' }), { pollMs: 20 });
    const bId = b.session.id;
    if (!bId) throw new Error('b is not registered');
    const wakes = pendingWakes(b.db(), bId, EpochMs.parse(hub.clock.t));
    expect(wakes.map((w) => w.body)).toEqual(['Is port 5173 yours?']);
    const [first] = wakes;
    if (!first) throw new Error('no wake');
    replyToMessage(b, ReplyInput.parse({ to: first.id, body: 'yes, mine' }));
    const result = await asking;
    expect(result.status).toBe('answered');
  });

  it('the delivery note names the recipient’s project when it differs', () => {
    const a = agent('a', X);
    agent('b', Y);
    agent('c', X);
    agent('n', null);
    expect(send(a, { to: 'b' }).delivery).toMatch(/^b \(in y\) /);
    expect(send(a, { to: 'c' }).delivery).toMatch(/^c can't be woken/);
    expect(send(a, { to: 'n' }).delivery).toMatch(/^n \(in no repo\) /);
  });

  it('a path "about" across projects is refused; a resource "about" is fine', () => {
    const a = agent('a', X);
    agent('b', Y);
    agent('n', null);
    for (const to of ['b', 'n']) {
      try {
        send(a, { to, about: 'src/a.ts' });
        expect.unreachable();
      } catch (e) {
        expect((e as HubError).code).toBe('INVALID_INPUT');
        expect((e as HubError).message).toContain('paths only mean something inside one repo');
      }
    }
    expect(send(a, { to: 'b', about: 'res:port/5173' }).to).toBe('b');
  });
});

describe('git staleness stays inside one project', () => {
  /** A message with a path target and a sender HEAD, as only a same-project send writes it. */
  function forcePathAbout(ctx: HubContext, id: string) {
    ctx.db().prepare('UPDATE messages SET about_key = ?, sender_head = ? WHERE id = ?').run('src/a.ts', TEST_HEAD, id);
  }

  it.each([
    ['across projects', X, Y, 0, 'live'],
    ['two sessions outside any repo', null, null, 0, 'live'],
    ['one project', X, X, 1, 'changed-since'],
  ] as const)('%s: %i git calls, state %s', (_name, from, to, calls, state) => {
    const a = agent('a', from);
    const counting = countingGit(to);
    const b = agent('b', to, counting.git);
    forcePathAbout(a, send(a, { to: 'b' }).messageId);
    counting.calls.n = 0;
    expect(readInbox(b).messages.map((m) => m.state)).toEqual([state]);
    expect(counting.calls.n).toBe(calls);
  });
});

describe('replies', () => {
  it('a reply whose original vanished before the transaction → NOT_FOUND, not INTERNAL', () => {
    const a = agent('a', X);
    const b = agent('b', X);
    const { messageId } = send(a, { to: 'b', kind: 'question' });
    const db = b.db();
    const exec = db.exec.bind(db);
    db.exec = (sql: string) => {
      if (/^BEGIN/i.test(sql)) {
        const other = new DatabaseSync(String(hub.agent().location().path));
        other.prepare('DELETE FROM messages WHERE id = ?').run(messageId);
        other.close();
      }
      exec(sql);
    };
    expect(() => replyToMessage(b, ReplyInput.parse({ to: messageId, body: 'ok' }))).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }) as HubError,
    );
  });
});

describe('questions that follow a name', () => {
  function endedHolder(name: string, project: string | null, auto = false) {
    const old = agent(name, project);
    const asker = agent(`asks-${name}`, project);
    send(asker, { to: name, kind: 'question', body: `question for ${name}` });
    old.db().prepare('UPDATE agents SET ended_at = :t, name_auto = :auto WHERE name = :name').run({ t: hub.clock.t, auto: auto ? 1 : 0, name });
  }
  const inherited = (name: string, project: string | null) => {
    const ctx = hub.agent({ project });
    return registerAgent(ctx, RegisterInput.parse({ name, task: 't' })).inherited;
  };

  it('an explicit name in the same project inherits, as before', () => {
    endedHolder('worker', X);
    expect(inherited('worker', X)).toBe(1);
  });

  it("another project's holder of the name passes nothing on", () => {
    endedHolder('worker', Y);
    expect(inherited('worker', X)).toBe(0);
  });

  it("an auto-named holder's questions are not inherited", () => {
    endedHolder('x-1', X, true);
    expect(inherited('x-1', X)).toBe(0);
  });

  it('outside any repo nothing is inherited (NULL is no project)', () => {
    endedHolder('loose', null);
    expect(inherited('loose', null)).toBe(0);
  });
});

describe('an unknown recipient', () => {
  it(`with 30 live agents the error names ${UNKNOWN_NAME_LIST_MAX}, this project's first, then "+N more"`, () => {
    const me = agent('me', X);
    for (let i = 0; i < 25; i++) agent(`far-${String(i).padStart(2, '0')}`, Y);
    for (let i = 0; i < 4; i++) agent(`near-${i}`, X);
    try {
      send(me, { to: 'nobody' });
      expect.unreachable();
    } catch (e) {
      const message = (e as HubError).message;
      const list = message.slice(message.indexOf('Live agents: ') + 13);
      const names = list.split(' +')[0]?.split(', ') ?? [];
      expect(names).toHaveLength(UNKNOWN_NAME_LIST_MAX);
      expect(names.slice(0, 4)).toEqual(['near-0', 'near-1', 'near-2', 'near-3']);
      expect(message).toContain('+19 more (hub_list_agents)');
      expect(message).not.toContain('me,');
    }
  });
});
