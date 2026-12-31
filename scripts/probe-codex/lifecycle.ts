/** F0 questions 1 to 3: subagents; resume, fork and compaction; turns that don't end normally. */
import { alive, nap, until, type Rig } from './rig.ts';
import type { Question } from './questions.ts';

export const addFile = (name: string) => `*** Begin Patch\n*** Add File: ${name}\n+x\n*** End Patch\n`;
export const visible = { call: 'visible', namespace: 'mcp__probe', args: {} };
const free = { sandbox: 'danger-full-access', approvalPolicy: 'never' };
const starts = (rig: Rig) => rig.entries().filter((e) => e.ev === 'start');

export const subagent: Question = async (open) => {
  let root = '';
  const collab = (call: string, args: object) => ({ call, namespace: 'collaboration', args });
  const rig = await open({
    script: ({ thread, turn }) =>
      thread === root
        ? ([collab('spawn_agent', { task_name: 'child', message: 'child work', fork_turns: 'none' }), visible, { patch: addFile('root.txt') }, collab('wait_agent', { timeout_ms: 10_000 })][turn] ?? { say: 'root done' })
        : ([visible, { patch: addFile('child.txt') }][turn] ?? { say: 'child done' }),
  });
  const client = await rig.client();
  root = await client.thread({ cwd: rig.work, model: 'gpt-6-sol', ...free }); // its default tools include subagents
  await client.turn(root, 'go');
  await nap(1_000); // a late SubagentStop-like call would show up here
  const calls = rig.hooks();
  const child = calls.filter((c) => c.meta.threadId !== root);
  const model = rig.entries().filter((e) => e.m?.method === 'tools/call' && e.m.params?.name === 'visible').map((e) => e.m?.params?._meta ?? {});
  const childModel = model.find((m) => m.threadId !== root);
  return {
    findings: [
      `servers: ${starts(rig).length}; the subagent has its own: ${child.every((c) => c.pid !== calls[0]?.pid)}`,
      `the subagent's hook calls: ${child.map((c) => c.event).join(', ')}`,
      `its hooks' session_id is the root thread's: ${child.length > 0 && child.every((c) => c.args.session_id === root)}`,
      `its model calls: sessionId is the root's: ${childModel?.sessionId === root}, threadId is its own: ${childModel !== undefined && childModel.threadId !== root}`,
    ],
    fixtures: rig,
    root,
  };
};

export const sessions: Question = async (open) => {
  const rig = await open({ script: ({ last }) => ({ say: `ok ${last.length}` }) });
  const findings: string[] = [];
  const last = () => rig.hooks('SessionStart').at(-1);
  const count = () => rig.hooks('SessionStart').length;
  const a = await rig.client();
  const first = await a.thread({ cwd: rig.work });
  await a.turn(first, 'one');
  const server = last()?.pid ?? 0;

  /** Runs `act` and a turn, then says which SessionStart that caused. */
  const see = async (what: string, client: typeof a, act: () => Promise<string>) => {
    const before = count();
    const serversBefore = starts(rig).length;
    const thread = await act();
    await client.turn(thread, what);
    const start = count() > before ? last() : undefined;
    findings.push(`${what}: ${start ? `source=${String(start.args.source)}` : 'no SessionStart'}, thread ${thread === first ? 'unchanged' : 'new'}, new servers: ${starts(rig).length - serversBefore}`);
    return thread;
  };
  await see('compaction', a, async () => {
    await a.rpc('thread/compact/start', { threadId: first });
    await until('the compaction to end', () => a.notices.filter((n) => n.method === 'turn/completed').length >= 2);
    await nap(1_500);
    findings.push(`1.5 s after a compaction, before any prompt: SessionStart calls since: ${count() - 1}`);
    return first;
  });
  await see('resume while loaded', a, () => a.thread({ threadId: first }, 'resume'));
  await see('fork', a, () => a.thread({ threadId: first }, 'fork'));

  let goneAt: number | null = null;
  const watch = setInterval(() => {
    if (goneAt === null && !alive(server)) goneAt = Date.now();
  }, 10);
  await see('archive, unarchive, resume at once', a, async () => {
    await a.rpc('thread/archive', { threadId: first });
    await a.rpc('thread/unarchive', { threadId: first });
    return a.thread({ threadId: first }, 'resume');
  });
  await nap(3_500);
  clearInterval(watch);
  const next = starts(rig).at(-1)?.t ?? 0;
  findings.push(goneAt === null ? 'the old server was STILL alive 3.5 s after the resume' : `the old server was gone ${next - goneAt} ms before the new one started (negative: after)`);
  await a.stop();
  const b = await rig.client();
  await see('resume in a new process', b, () => b.thread({ threadId: first }, 'resume'));
  return { findings };
};

/** Whether `Interrupt` and `SessionEnd` would tell the hub anything the five hooks it installs don't. */
export const otherEvents: Question = async (open) => {
  const rig = await open({
    events: ['UserPromptSubmit', 'Stop', 'Interrupt', 'SessionEnd'],
    script: ({ last }) => ({ say: 'ok', afterMs: last === 'slow' ? 4_000 : 0 }),
  });
  const client = await rig.client();
  const seen = async (thread: string, ms: number) => {
    await nap(ms);
    return rig.hooks().filter((c) => c.meta.threadId === thread || c.args.session_id === thread).map((c) => c.event).join(', ');
  };
  const begin = async () => {
    const thread = await client.thread({ cwd: rig.work });
    await client.turn(thread, 'one');
    return thread;
  };
  const a = await begin();
  const turnId = await client.start(a, 'slow');
  await until('the model request', () => rig.model.requests.some((r) => r.last === 'slow'));
  await client.rpc('turn/interrupt', { threadId: a, turnId });
  await client.ended(turnId);
  const findings = [`a turn, then an interrupted one: ${await seen(a, 1_000)}`];
  const pid = rig.hooks().find((c) => c.meta.threadId === a)?.pid ?? 0;
  const t0 = Date.now();
  await client.rpc('thread/archive', { threadId: a });
  await until('the server to exit', () => !alive(pid), 8_000);
  const gone = Date.now() - t0;
  const end = rig.hooks('SessionEnd')[0];
  findings.push(`archived: ${end ? `SessionEnd after ${end.t - t0} ms` : 'no SessionEnd call reached the server'}; its server gone after ${gone} ms`);
  const b = await begin();
  await client.stop();
  findings.push(`Codex killed: ${await seen(b, 2_000)}; the thread's server is gone: ${!alive(rig.hooks().find((c) => c.meta.threadId === b)?.pid ?? 0)}`);
  return { findings };
};

export const endings: Question = async (open) => {
  const rig = await open({
    script: ({ last }) => (last === 'slow' ? { say: 'late', afterMs: 4_000 } : last === 'broken' ? { fail: 400 } : last === 'down' ? { fail: 500 } : { say: 'ok' }),
  });
  const client = await rig.client();
  const thread = await client.thread({ cwd: rig.work });
  const findings: string[] = [];
  for (const text of ['normal', 'slow', 'broken', 'down']) {
    const before = rig.hooks('Stop').length;
    const requests = rig.model.requests.length;
    const turnId = await client.start(thread, text);
    if (text === 'slow') {
      await until('the model request', () => rig.model.requests.length > requests);
      await client.rpc('turn/interrupt', { threadId: thread, turnId });
    }
    const end = await client.ended(turnId);
    await nap(1_500);
    findings.push(`${text === 'slow' ? 'interrupted' : text}: turn ${end.params.turn?.status}, Stop calls: ${rig.hooks('Stop').length - before}`);
  }
  return { findings };
};
