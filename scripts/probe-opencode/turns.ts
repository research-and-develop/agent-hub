/** What happens around a turn: the step and idle hooks, a hold, starting a turn from outside, a compaction. */
import { mentions } from './fakeModel.ts';
import type { Question } from './questions.ts';
import { nap, until, type Rig } from './rig.ts';

const firsts = (rig: Rig, id: string) => rig.log('step').filter((e) => e.s === id).map((e) => e.first);
const idles = (rig: Rig, id: string) => rig.log('idle').filter((e) => e.s === id).length;

/** O6, O7, O25: notes, the hold, the system prompt. */
export const hooks: Question = async (open, found) => {
  const rig = await open({
    plugin: { stepNote: 'STEP-NOTE', holdOn: 'please hold', system: 'HUB-INSTRUCTIONS' },
    script: ({ tools, afterTool, last, users }) => (tools.length && !afterTool && !/HOLD-NOTE|again/.test(last) && !users.includes('again') ? { call: 'probe_who' } : { say: 'ok' }),
  });
  const id = await rig.session();
  const end = await rig.turn(id, 'please hold');
  await nap(300);
  const [first, second, third] = rig.turns();
  const roles = (first?.messages ?? []).filter((m) => JSON.stringify(m).includes('STEP-NOTE')).map((m) => m.role);
  found.is('O6', 'a message added in the step hook reaches that model call as a user message', roles.join() === 'user', roles);
  found.is('O6', 'and is still in the history of the later calls', !!second && mentions(second, 'STEP-NOTE') && !!third && mentions(third, 'STEP-NOTE'));
  found.is('O7', 'a message sent in the idle hook keeps the turn going, as one execution', !!third && mentions(third, 'HOLD-NOTE') && rig.ends(id).length === 1 && end === 'succeeded', `${rig.turns().length} model calls, idle hook ran ${idles(rig, id)} times`);
  found.is('O6', '`first` is true at the start, false after a tool and after a hold', JSON.stringify(firsts(rig, id)) === '[true,false,false]', firsts(rig, id));
  found.is('O25', 'text added to `system` in the context hook reaches the model', rig.turns().every((r) => r.messages.some((m) => m.role === 'system' && JSON.stringify(m).includes('HUB-INSTRUCTIONS'))));
  found.is('O25', 'the context hook runs once per model call', rig.log('context').length === rig.turns().length, `${rig.log('context').length} of ${rig.turns().length}`);
  await rig.turn(id, 'again');
  found.is('O6', 'the next turn starts with `first` true', firsts(rig, id).at(-1) === true);
  found.is('O20', 'session ids start with ses_', id.startsWith('ses_'), id);
  const [unknown] = rig.log('unknown-hook');
  found.is('O8', 'registering a hook that does not exist gives no error', unknown?.error === null, unknown?.error);
};

/** O7, O11: a synthetic message in every state a session can be in. */
export const wake: Question = async (open, found) => {
  const rig = await open({
    script: ({ tools, last }) => {
      if (!tools.length) return { say: 'a title' };
      if (last.includes('broken')) return { fail: 400 };
      return { say: 'ok', afterMs: last.includes('slow') ? 1_500 : 0 };
    },
  });
  const id = await rig.session();
  await rig.turn(id, 'hi');
  /** ms until the model was asked with this text; null: it wasn't. */
  const wakes = async (text: string, ms = 4_000) => {
    const t0 = Date.now();
    await rig.synthetic(id, text);
    const hit = await until(text, () => rig.turns().find((r) => r.at >= t0 && mentions(r, text)), ms).catch(() => null);
    return hit ? hit.at - t0 : null;
  };
  /** Waits until `n` executions have ended and nothing runs any more. */
  const settled = async (n: number) => {
    await until(`execution ${n} to end`, () => rig.ends(id).length >= n);
    await rig.api('POST', `/api/experimental/session/${id}/wait`);
    await nap(150);
  };
  const started = async (row: string, fact: string, text: string) => {
    const n = rig.ends(id).length;
    const ms = await wakes(text);
    found.is(row, fact, ms !== null, ms === null ? 'no model call in 4 s' : `${ms} ms`);
    if (ms !== null) await settled(n + 1);
  };

  await started('O11', 'a synthetic message starts a turn in an idle session', 'WAKE-IDLE');

  const ends = rig.ends(id).length;
  await rig.prompt(id, 'slow');
  await until('the slow call', () => rig.turns().at(-1)?.last.includes('slow'));
  const joined = await wakes('WAKE-BUSY');
  await settled(ends + 1);
  found.is('O11', 'in a busy session it joins the running turn', joined !== null && rig.ends(id).length === ends + 1, `${rig.ends(id).length - ends} execution`);

  let idle = idles(rig, id);
  const failed = await rig.turn(id, 'broken');
  found.is('O7', 'the idle hook does not run after a failed turn', failed === 'failed' && idles(rig, id) === idle, failed);
  await started('O11', 'a failed turn does not stop a later wake', 'WAKE-FAILED');

  idle = idles(rig, id);
  const before = rig.ends(id).length;
  await rig.prompt(id, 'slow two');
  await until('the slow call', () => rig.turns().at(-1)?.last.includes('slow two'));
  await rig.api('POST', `/api/session/${id}/interrupt`, {});
  const how = await until('the interrupt', () => rig.ends(id)[before]);
  await nap(300);
  found.is('O7', 'nor after an interrupted one', how === 'interrupted' && idles(rig, id) === idle, how);
  await started('O11', 'an interrupted turn does not either', 'WAKE-INTERRUPTED');

  await rig.stop();
  await rig.start();
  await started('O11', 'a session wakes after a server restart', 'WAKE-RESTART');

  const messages = (await rig.api<{ data: { id: string; type: string }[] }>('GET', `/api/session/${id}/context`)).data;
  const user = messages.find((m) => m.type === 'user');
  await rig.api('POST', `/api/session/${id}/revert/stage`, { messageID: user?.id });
  const reverted = await wakes('WAKE-REVERT', 2_500);
  found.is('O11', 'with a revert staged it succeeds and starts nothing', reverted === null, reverted === null ? 'no model call in 2.5 s' : `${reverted} ms`);
};

/** The headings OpenCode's summary prompt asks for; a summary without them fails the compaction. */
const SUMMARY = ['## Objective', '## Requirements', '## Decisions', '## Work State', '### Completed', '### Active', '### Blocked', '## Next Move', '## Relevant Files', '## Important Context'].map((h) => `${h}\n\n- x`).join('\n\n');

/** O8, O23: a compaction. */
export const compaction: Question = async (open, found) => {
  const rig = await open({
    plugin: { stepNote: 'STEP-NOTE' },
    script: ({ last }) => ({ say: /MUST use this format|## Objective/.test(last) ? SUMMARY : 'ok' }),
  });
  const id = await rig.session();
  for (const n of [1, 2, 3]) await rig.turn(id, `turn ${n} ${'lorem ipsum '.repeat(900)}`);
  const seen = { step: firsts(rig, id).length, idle: idles(rig, id), ends: rig.ends(id).length };
  await rig.api('POST', `/api/session/${id}/compact`, {});
  const over = await until('the compaction', () => rig.events.find((e) => /^session\.compaction\.(ended|failed)$/.test(e.type)));
  const end = await until('its execution', () => rig.ends(id)[seen.ends]);
  await nap(300);
  found.is('O23', 'a manual compaction ends with session.compaction.ended', over.type === 'session.compaction.ended', over.type);
  found.is('O8', 'it runs neither the step nor the idle hook, and its execution ends as succeeded', end === 'succeeded' && firsts(rig, id).length === seen.step && idles(rig, id) === seen.idle, end);
  const calls = rig.turns().length;
  await rig.turn(id, 'after');
  const next = rig.turns()[calls];
  const notes = (next?.users ?? []).join('\n').split('STEP-NOTE').length - 1;
  found.is('O23', 'the notes added before it are gone', notes === 1, `${notes} note in the next call: the new one`);
  found.is('O23', 'the next turn starts with `first` true', firsts(rig, id)[seen.step] === true);
};
