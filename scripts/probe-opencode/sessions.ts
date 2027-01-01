/** Sessions that aren't a plain one in its own folder: subagents, forks, side threads, other machines, a move. */
import { existsSync } from 'node:fs';
import path from 'node:path';

import { mentions, textOf } from './fakeModel.ts';
import type { Question } from './questions.ts';
import { nap, until, type LogEntry, type Rig, type SessionInfo } from './rig.ts';

const events = (rig: Rig, type: string) => rig.events.filter((e) => e.type === type);

/** O13: whose id a subagent's hooks carry, and who waits for it. */
export const subagents: Question = async (open, found) => {
  const rig = await open({
    script: ({ tools, users, afterTool }) => {
      if (!tools.length) return { say: 'a title' };
      if (users.some((u) => u.includes('CHILD-TASK'))) return afterTool ? { say: 'CHILD-RESULT', afterMs: 1_500 } : { call: 'probe_who' };
      return users.some((u) => u.includes('spawn')) && !afterTool && users.length === 1 ? { call: 'subagent', args: { agent: 'general', description: 'a task', prompt: 'CHILD-TASK' } } : { say: 'ok' };
    },
  });
  const id = await rig.session();
  await rig.turn(id, 'spawn');
  const endedAt = Date.now();
  const kid = await until('the child session', () => events(rig, 'session.created').map((e) => e.data.sessionID).find((s) => s !== undefined && s !== id));
  const working = rig.ends(kid).length === 0;
  const woken = await until('the result to wake the parent', () => rig.turns().find((r) => r.at > endedAt && mentions(r, 'CHILD-RESULT') && !r.users.includes('CHILD-TASK'))).catch(() => null);
  await until('the second end', () => rig.ends(id).length >= 2).catch(() => undefined);

  found.is('O13', "a subagent's session has a `parentID`", (await rig.info(kid)).parentID === id);
  const of = (ev: string) => rig.log(ev).filter((e) => e.s === kid).length;
  found.is('O13', "its hooks and tool calls carry the child's own session id", of('step') > 0 && of('before') > 0 && of('who') === 1, { step: of('step'), idle: of('idle'), 'execute.before': of('before'), prompt: of('prompt') });
  found.is('O13', "the parent's turn can end while it still works", working);
  found.is('O13', 'its result wakes the parent later', woken !== null && rig.ends(id).length === 2, woken ? `${woken.at - endedAt} ms after the parent's turn` : 'not woken');
  const background = rig.log('idle').find((e) => e.s === id)?.background;
  found.is('O13', "the parent's idle hook lists it as background work", JSON.stringify(background) === '["subagent"]', background);

  const fork = (await rig.api<{ data: SessionInfo }>('POST', `/api/session/${id}/fork`, {})).data;
  found.is('O13', 'a fork has no `parentID`', fork.parentID === undefined && fork.fork?.sessionID === id, { parentID: fork.parentID ?? null, fork: fork.fork?.sessionID === id ? 'the source' : fork.fork });
};

const flags = async (rig: Rig) => (await rig.api<{ data: Record<string, boolean> }>('GET', `/api/experimental/flag?location%5Bdirectory%5D=${encodeURIComponent(rig.work)}`)).data;

/** Plan question F0.1: a `/btw` side thread. */
export const sideThreads: Question = async (open, found) => {
  const script = ({ users }: { users: string[] }) => ({ say: users.some((u) => u.includes('aside')) ? 'side answer' : 'ok' });
  const [plain, rig] = [await open({ script }), await open({ script, plugin: { look: true }, env: { OPENCODE_FLAGS: 'side_threads' } })];
  const off = await flags(plain);
  found.is('F0.1', 'the flag `side_threads` is off by default', off.side_threads === false, off);
  const id = await rig.session();
  await rig.turn(id, 'hi');
  const side = (await rig.api<{ data: SessionInfo }>('POST', `/api/experimental/session/${id}/side`, { question: 'aside?' })).data;
  await until('its turn', () => rig.ends(side.id)[0]);
  await nap(300);
  const seen = rig.log('looked').map((e) => e.session as SessionInfo).find((s) => s.id === side.id);
  found.is('F0.1', 'a side thread is a session of its own without a `parentID`; `fork` names its session', seen !== undefined && seen.parentID === undefined && seen.fork?.sessionID === id, { parentID: seen?.parentID ?? null, fork: seen?.fork?.sessionID === id ? 'the main session' : null });
  const forked = rig.log('event').find((e) => e.type === 'session.forked' && e.s === side.id);
  found.is('F0.1', 'only the event session.forked tells a plugin that it is no plain fork: metadata.sideThread', (forked?.metadata as { sideThread?: boolean } | undefined)?.sideThread === true, { event: forked?.metadata ?? null });
  const asked = (await rig.api<{ data: { mainSessionID: string } | null }>('GET', `/api/experimental/session/${side.id}/side/metadata`)).data;
  found.is('F0.1', 'later the HTTP API still says whose it is (side/metadata)', asked?.mainSessionID === id);
  const own = (ev: string) => rig.log(ev).filter((e) => e.s === side.id).length;
  found.also(`its own hook calls: prompt ${own('prompt')}, step ${own('step')}, idle ${own('idle')}`);
};

/** Plan question F0.2: paths like `gpu:/…`. */
export const machines: Question = async (open, found) => {
  const target = { remote: 'gpu:/probe/x.txt', local: '' };
  const ask = async (env: Record<string, string>) => {
    let next = 0;
    const rig = await open({
      env,
      plugin: {},
      script: ({ tools }) => {
        const file = tools.length ? [target.remote, target.local][next++] : undefined;
        return file === undefined ? { say: 'ok' } : { call: 'write', args: { path: file, content: 'x' } };
      },
    });
    target.local = `local:${path.join(rig.work, 'local.txt').replaceAll('\\', '/')}`;
    await rig.turn(await rig.session(), 'go');
    const [remote = '', local = ''] = (rig.turns().at(-1)?.messages ?? []).filter((m) => m.role === 'tool').map((m) => textOf(m.content));
    return { remote, local, wrote: existsSync(path.join(rig.work, 'local.txt')) };
  };
  const [off, on] = [await ask({}), await ask({ OPENCODE_FLAGS: 'machines' })];
  found.is('F0.2', 'the flag `machines` is off by default: `gpu:/…` is not read as another machine', !/machine/i.test(off.remote) && /machine/i.test(on.remote), { default: off.remote.slice(0, 90), 'flag on': on.remote.slice(0, 90) });
  found.is('F0.2', '`local:<path>` is this machine only with the flag on', on.wrote && !off.wrote, { default: off.local.slice(0, 90), 'flag on': on.local.slice(0, 60) });
};

/** Plan question F0.3: a session that changes folder. */
export const move: Question = async (open, found) => {
  const rig = await open({ script: () => ({ say: 'ok' }) });
  const id = await rig.session();
  await rig.turn(id, 'one');
  await rig.api('POST', `/api/session/${id}/move`, { directory: rig.work2 });
  const moved = await until('session.moved', () => rig.log('event').find((e) => e.type === 'session.moved')).catch(() => null);
  const info = await rig.info(id);
  found.is('F0.3', 'session.moved comes when a session changes folder, and names the new one', moved !== null && JSON.stringify(moved.data).includes('work2') && path.basename(info.location.directory) === 'work2', moved?.data);
  const before = rig.log().length;
  await rig.turn(id, 'two');
  await nap(300);
  const where = (ev: string, log: LogEntry[]) => [...new Set(log.filter((e) => e.ev === ev && e.s === id).map((e) => path.basename(e.dir ?? '')))].join();
  const after = rig.log().slice(before);
  const ran = Object.fromEntries(['prompt', 'context', 'step', 'idle'].map((ev) => [ev, where(ev, after)]));
  found.is('F0.3', "its hooks then run in the destination's instance only", Object.values(ran).every((w) => w === 'work2'), ran);
  const tools = rig.turns().at(-1)?.tools.includes('probe_who');
  found.is('F0.3', "the destination's plugin tools are offered in the next turn", tools === true);

  const hears = () => rig.log('event').filter((e) => e.type === 'session.moved').map((e) => path.basename(e.dir ?? ''));
  const first = hears();
  found.is('F0.3', "a destination that wasn't loaded yet misses the event", first.join() === 'work', { heard: first });
  await rig.api('POST', `/api/session/${id}/move`, { directory: rig.work });
  await until('both to hear of the move back', () => hears().length >= first.length + 2, 5_000).catch(() => undefined);
  const second = hears().slice(first.length);
  found.is('F0.3', 'one that was gets it, as the source does', second.sort().join() === 'work,work2', { heard: second });
};
