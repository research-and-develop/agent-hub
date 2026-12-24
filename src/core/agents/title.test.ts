/**
 * The hub name and the session's name in its harness stay the same one. Each
 * hook call is a context of its own (`sharedHub`), like the real processes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { sendMessage } from '../messages/send';
import { AgentName, EpochMs, HarnessVersion, Pid, RegisterInput, SendMessageInput, SessionTitle, type NameSource } from '../schemas';
import { requireSession, startSession } from '../session';
import { sharedHub, type TestContextOptions } from '../testContext';
import { STALE_AFTER_MS, endSession } from './liveness';
import { getAgent } from './queries';
import { registerAgent } from './register';
import { NO_NEWS, syncTitle, titleStep } from './title';

const title = (t: string | null) => (t === null ? null : SessionTitle.parse(t));

describe('titleStep: what a title means for a session', () => {
  const NOTHING = { do: 'nothing' };
  const follow = (base: string) => ({ do: 'follow', base });
  type Own = [from: NameSource | null, name: string, title: string | null, titleSet: string | null];
  const unnamed: Own = [null, 'x-1', null, null];
  const followed: Own = ['harness', 'login-bug', 'Login bug', null];
  const picked: Own = ['agent', 'api', null, null]; // not shown yet
  const asked: Own = ['agent', 'api', null, 'api']; // asked for, not seen
  const shown: Own = ['agent', 'api', 'api', 'api'];
  const repicked: Own = ['agent', 'web', 'api', 'api'];
  const reasked: Own = ['agent', 'web', 'api', 'web'];
  const env: Own = ['env', 'api', null, null];

  it.each<[string, Own, string | null, object, object]>([
    // at a prompt, then at a session start (or on a harness that takes no title)
    ['unnamed, still unnamed', unnamed, null, NOTHING, NOTHING],
    ['unnamed → the user names it', unnamed, 'Login bug', follow('login-bug'), follow('login-bug')],
    ['unnamed → a name with nothing usable', unnamed, 'Преглед', NOTHING, NOTHING],
    ['the user’s name, unchanged', followed, 'Login bug', NOTHING, NOTHING],
    ['the user’s name → another', followed, 'Logout bug', follow('logout-bug'), follow('logout-bug')],
    ['the user’s name → the same slug', followed, 'login-bug', follow('login-bug'), follow('login-bug')],
    ['the user’s name → gone', followed, null, { do: 'drop' }, { do: 'drop' }],
    ['the user’s name → nothing usable', followed, 'Преглед', { do: 'drop' }, { do: 'drop' }],
    ['the agent’s pick, session unnamed', picked, null, { do: 'show' }, NOTHING],
    ['the agent’s pick, the user names the session', picked, 'Login bug', follow('login-bug'), follow('login-bug')],
    ['the agent’s pick, the user’s name unusable: never shown over', picked, 'Преглед', NOTHING, NOTHING],
    ['asked for, but the request was lost', asked, null, { do: 'show' }, NOTHING],
    ['asked for, and now it is there', asked, 'api', { do: 'seen' }, { do: 'seen' }],
    ['asked for, but the user was faster', asked, 'Login bug', follow('login-bug'), follow('login-bug')],
    ['shown', shown, 'api', NOTHING, NOTHING],
    ['shown → the user renames', shown, 'Login bug', follow('login-bug'), follow('login-bug')],
    ['shown → gone (another conversation)', shown, null, { do: 'show' }, { do: 'drop' }],
    ['shown, then the agent picks another', repicked, 'api', { do: 'show' }, NOTHING],
    ['the second request was lost: the first name is still the agent’s', reasked, 'api', { do: 'show' }, NOTHING],
    ['the second request arrived', reasked, 'web', { do: 'seen' }, { do: 'seen' }],
    ['the user goes back to an earlier pick once the second was seen', ['agent', 'web', 'web', 'web'], 'api', follow('api'), follow('api')],
    ['back to the first pick before the second was seen', ['agent', 'api', 'api', 'web'], 'api', { do: 'seen' }, { do: 'seen' }],
    ['AGENT_HUB_NAME, session unnamed', env, null, NOTHING, NOTHING],
    ['AGENT_HUB_NAME, session named', env, 'Login bug', NOTHING, NOTHING],
  ])('%s', (_what, [name_from, name, seen, set], now, atPrompt, atStart) => {
    const own = { name: AgentName.parse(name), name_from, title: title(seen), title_set: title(set) };
    expect(titleStep(own, title(now), true)).toEqual(atPrompt);
    expect(titleStep(own, title(now), false)).toEqual(atStart);
  });
});

const X = 'D:\\dev\\x';
let hub = sharedHub();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
});

/** A Claude Code session in repo X, joined like the MCP server does. */
function session(claude: number, opts: Omit<TestContextOptions, 'dbPath' | 'clock'> = {}) {
  const ctx = hub.agent({ project: X, defaultNames: true, ...opts });
  ctx.session.clientKind = 'claude-code';
  ctx.session.harness = { kind: 'claude-code', pid: Pid.parse(claude), version: HarnessVersion.parse('2.1.358') };
  startSession(ctx);
  const row = () => {
    const agent = ctx.session.id && getAgent(ctx.db(), ctx.session.id);
    if (!agent) throw new Error('not joined');
    return agent;
  };
  return {
    ctx,
    row,
    /** One hook call that says the session is called `t` now. */
    says: (t: string | null, canShow = true) => syncTitle(hub.agent(), row(), title(t), canShow),
    register: (name: string, task = 't') => registerAgent(ctx, RegisterInput.parse({ name, task })),
    end: () => endSession(ctx.db(), row().session_id, EpochMs.parse(hub.clock.t)),
  };
}
type Session = ReturnType<typeof session>;
const ask = (from: Session, to: string, body = 'yours?') => sendMessage(from.ctx, SendMessageInput.parse({ to, kind: 'question', body }));
const inboxOf = (s: Session) => s.ctx.db().prepare('SELECT body FROM messages WHERE to_session = ? ORDER BY rowid').all(s.row().session_id).map((m) => m.body);

describe('the hub name follows the user’s', () => {
  it('a session named at its start leaves its default name', () => {
    const s = session(701);
    expect(s.says('My Window')).toEqual({ renamed: { from: 'x-1', to: 'my-window', base: 'my-window' }, show: null });
    expect(s.row()).toMatchObject({ name: 'my-window', name_auto: false, name_from: 'harness', title: 'My Window', title_set: null });
  });

  it('saying it again changes nothing, and takes no lock', () => {
    const s = session(701);
    s.says('My Window');
    const hook = hub.agent();
    const exec = vi.spyOn(hook.db(), 'exec');
    expect(syncTitle(hook, s.row(), title('My Window'), true)).toEqual(NO_NEWS);
    expect(exec).not.toHaveBeenCalled();
  });

  it('two hooks with the same news: one renames, the other finds it done', () => {
    const s = session(701);
    const before = s.row();
    const [a, b] = [hub.agent(), hub.agent()];
    expect(syncTitle(a, before, title('My Window'), false).renamed).not.toBeNull();
    expect(syncTitle(b, before, title('My Window'), false)).toEqual(NO_NEWS);
  });

  it('a hook that read the session before its agent registered does not undo that', () => {
    const s = session(701);
    s.says('My Window');
    const before = s.row();
    s.says(null, false); // a hook beside this one was first
    s.register('billing');
    expect(syncTitle(hub.agent(), before, null, false)).toEqual(NO_NEWS);
    expect(s.row().name).toBe('billing');
  });

  it('a second live session of that name gets -2, and keeps it when the first one leaves', () => {
    const [a, b] = [session(701), session(702)];
    a.says('api');
    expect(b.says('api').renamed).toEqual({ from: 'x-2', to: 'api-2', base: 'api' });
    a.end();
    expect(b.says('api')).toEqual(NO_NEWS);
    expect(b.row().name).toBe('api-2');
  });

  it('a window that was closed without a goodbye gives its name up, and its questions; one that only sleeps does not', () => {
    const [closed, s, asker] = [session(701), session(702), session(703)];
    closed.says('api');
    ask(asker, 'api');
    hub.clock.advance(STALE_AFTER_MS + 1);
    const hook = (gone: number[]) => syncTitle(hub.agent({ isPidAlive: (p) => !gone.includes(p) }), s.row(), title('api'), true).renamed?.to;
    expect(hook([])).toBe('api-2'); // its server still runs
    s.says('something else');
    expect(hook([closed.ctx.pid])).toBe('api');
    expect(closed.row().ended_at).not.toBeNull();
    expect(inboxOf(s)).toEqual(['yours?']);
  });

  it('from a longer name to its beginning (agent-hub-1224 → agent-hub)', () => {
    const s = session(701);
    s.says('agent-hub-1224');
    expect(s.says('agent-hub').renamed).toMatchObject({ to: 'agent-hub' });
  });

  it('another spelling of the same name is no news', () => {
    const s = session(701);
    s.says('Login bug');
    expect(s.says('login-bug')).toEqual(NO_NEWS);
    expect(s.row()).toMatchObject({ name: 'login-bug', title: 'login-bug' });
  });

  it('a name that goes away leaves a default one, and the agent may pick again', () => {
    const s = session(701);
    s.says('My Window');
    expect(s.says(null).renamed).toEqual({ from: 'my-window', to: 'x-1', base: null });
    expect(s.row()).toMatchObject({ name_auto: true, name_from: null, title: null });
    expect(s.register('billing')).toMatchObject({ kept: false, agent: { name: 'billing', name_from: 'agent' } });
  });

  it('outside a repo the default name it goes back to comes from its folder', () => {
    const s = session(701, { project: null, cwd: 'C:\\Users\\me\\scratch' });
    s.says('My Window');
    expect(s.says(null).renamed).toMatchObject({ to: 'scratch-1' });
  });

  it('AGENT_HUB_NAME stays', () => {
    const s = session(701, { env: { AGENT_HUB_NAME: 'fixed' } });
    expect(s.says('My Window')).toEqual(NO_NEWS);
    expect(s.row()).toMatchObject({ name: 'fixed', name_from: 'env', title: null });
  });

  it('a row from before 006 with a chosen name follows too', () => {
    const s = session(701);
    s.register('chosen');
    s.ctx.db().prepare('UPDATE agents SET name_from = NULL WHERE session_id = ?').run(s.row().session_id);
    expect(s.says(null)).toEqual(NO_NEWS); // nobody knows who chose it: not shown
    expect(s.says('My Window').renamed).toMatchObject({ from: 'chosen', to: 'my-window' });
  });

  it('an ended session (laptop sleep) is left alone until it is back', () => {
    const s = session(701);
    s.end();
    expect(s.says('My Window')).toEqual(NO_NEWS);
    requireSession(s.ctx);
    expect(s.says('My Window').renamed).not.toBeNull();
  });
});

describe('questions follow the name', () => {
  it('a resumed session gets its name back, and the questions asked while it was live', () => {
    const [asker, old] = [session(701), session(702)];
    old.says('My Window');
    ask(asker, 'my-window');
    old.end();
    const resumed = session(703);
    expect(inboxOf(resumed)).toEqual([]);
    resumed.says('My Window');
    expect(resumed.row().name).toBe('my-window');
    expect(inboxOf(resumed)).toEqual(['yours?']);
  });

  it('…not from another project', () => {
    const [asker, old] = [session(701), session(702, { project: 'D:\\dev\\y' })];
    old.says('My Window');
    ask(asker, 'my-window');
    old.end();
    const other = session(703);
    other.says('My Window');
    expect(inboxOf(other)).toEqual([]);
  });

  it('a renamed session keeps what was sent to its old name', () => {
    const [asker, s] = [session(701), session(702)];
    ask(asker, 'x-2');
    s.says('My Window');
    expect(inboxOf(s)).toEqual(['yours?']);
  });
});

describe('the harness shows a name the agent picked', () => {
  it('from the next prompt on, until it is seen there', () => {
    const s = session(701);
    s.register('api');
    expect(s.says(null, false)).toEqual(NO_NEWS); // a session start, or a harness that takes no title
    expect(s.says(null)).toEqual({ renamed: null, show: 'api' });
    expect(s.says(null)).toEqual({ renamed: null, show: 'api' }); // the first request was lost
    expect(s.says('api')).toEqual(NO_NEWS);
    expect(s.row()).toMatchObject({ name: 'api', name_from: 'agent', title: 'api', title_set: 'api' });
  });

  it('never a default name, also when the agent gives it back to describe its task', () => {
    const s = session(701);
    expect(s.says(null)).toEqual(NO_NEWS);
    expect(s.register('x-1', 'the api')).toMatchObject({ kept: false, agent: { name: 'x-1', name_auto: true, task: 'the api' } });
    expect(s.says(null)).toEqual(NO_NEWS);
  });

  it('a second pick replaces the first, also when its request was lost once', () => {
    const s = session(701);
    s.register('api');
    s.says(null);
    s.register('web');
    expect(s.says('api').show).toBe('web');
    expect(s.says('api').show).toBe('web');
    expect(s.says('web')).toEqual(NO_NEWS);
    expect(s.row().name).toBe('web');
  });

  it('back to the first pick: a request for the second that never arrived is forgotten', () => {
    const s = session(701);
    s.register('api');
    s.says(null);
    s.register('web');
    s.says('api'); // asks for web, and is lost
    s.register('api');
    expect(s.says('api')).toEqual(NO_NEWS);
    expect(s.says('web').renamed).toMatchObject({ from: 'api', to: 'web' }); // so this is the user
    expect(s.row().name_from).toBe('harness');
  });

  it('the user’s name wins over it, and stays', () => {
    const s = session(701);
    s.register('api');
    s.says(null);
    s.says('api');
    expect(s.says('Login bug').renamed).toEqual({ from: 'api', to: 'login-bug', base: 'login-bug' });
    expect(s.register('web')).toMatchObject({ kept: true, agent: { name: 'login-bug' } });
    expect(s.says('Login bug')).toEqual(NO_NEWS);
  });

  it('goes with its conversation: a new one without a name starts under a default name', () => {
    const s = session(701);
    s.register('api');
    s.says(null);
    s.says('api');
    expect(s.says(null, false).renamed).toEqual({ from: 'api', to: 'x-1', base: null });
  });
});
