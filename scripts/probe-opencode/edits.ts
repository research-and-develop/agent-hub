/** O9, O10: refusing an edit, adding a note to one, and which edit tools a model gets. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { textOf, type Reply } from './fakeModel.ts';
import type { Findings, Open, Question } from './questions.ts';
import { edited, type Rig } from './rig.ts';

const PLUGIN = { refuse: 'claimed', editNote: 'NOTE-FROM-HUB' };
const patch = (file: string, extra = '') => `*** Begin Patch\n${extra}*** Add File: ${file}\n+hello\n*** End Patch`;
const call = (name: string, args: object): Reply => ({ call: name, args });

/** One turn in which the model makes these calls, then stops. What the model got back for each. */
async function run(open: Open, model: string, calls: Reply[]): Promise<{ rig: Rig; results: string[] }> {
  let next = 0;
  const rig = await open({ plugin: PLUGIN, model, script: ({ tools }) => (tools.length ? (calls[next++] ?? { say: 'done' }) : { say: 'a title' }) });
  for (const file of ['old.txt', 'claimed.txt']) writeFileSync(path.join(rig.work, file), 'old');
  await rig.turn(await rig.session(), 'go');
  return { rig, results: (rig.turns().at(-1)?.messages ?? []).filter((m) => m.role === 'tool').map((m) => textOf(m.content)) };
}

const file = (rig: Rig, name: string) => (existsSync(path.join(rig.work, name)) ? readFileSync(path.join(rig.work, name), 'utf8') : null);
const refused = (found: Findings, what: string, result: string | undefined, untouched: boolean) =>
  found.is('O9', `an error thrown in execute.before refuses ${what}, and its text reaches the model`, untouched && result?.includes('PROBE-REFUSAL') === true, (result ?? 'no result').slice(0, 90));

export const edits: Question = async (open, found) => {
  const { rig, results } = await run(open, 'fake-1', [
    call('write', { path: 'claimed.txt', content: 'x' }),
    call('edit', { path: 'claimed.txt', oldString: 'old', newString: 'new' }),
    call('execute', { code: "return await tools.write({ path: 'claimed-too.txt', content: 'x' })" }),
    call('write', { path: 'new.txt', content: 'x' }),
    call('edit', { path: 'old.txt', oldString: 'old', newString: 'new' }),
  ]);
  const same = file(rig, 'claimed.txt') === 'old';
  refused(found, '`write`', results[0], same);
  refused(found, '`edit`', results[1], same);
  refused(found, 'a `write` from Code Mode', results[2], file(rig, 'claimed-too.txt') === null);
  const inner = rig.log('before').filter((e) => e.tool === 'write').map((e) => e.codemode);
  found.is('O9', 'which comes as its own call with `codemode: true`', JSON.stringify(inner) === '[false,true,false]', inner);
  const applied = file(rig, 'new.txt') === 'x' && file(rig, 'old.txt') === 'new';
  found.is('O9', "text added in execute.after reaches the model with the edit's own result", applied && [3, 4].every((i) => results[i]?.includes('NOTE-FROM-HUB')), (results[4] ?? '').slice(0, 120));
  found.is('O10', 'this model is offered `write` and `edit`, not `patch`', edited(rig.turns()[0]!) === 'edit+write', edited(rig.turns()[0]!));
};

export const patches: Question = async (open, found) => {
  const { rig, results } = await run(open, 'gpt-5.9-fake', [
    call('patch', { patchText: patch('claimed-too.txt') }),
    call('patch', { patchText: patch('plain.txt') }),
    call('patch', { patchText: patch('environment.txt', '*** Environment ID: other\n') }),
    call('patch', { patchText: '*** Begin Patch\n*** Update File: old.txt\n*** End of File\n*** Move to: moved.txt\n@@\n-old\n+new\n*** End Patch' }),
    call('patch', { patchText: patch('  spaces.txt  ') }),
  ]);
  found.is('O10', 'a model named gpt-… is offered `patch`, not `write` or `edit`', edited(rig.turns()[0]!) === 'patch', edited(rig.turns()[0]!));
  refused(found, '`patch`', results[0], file(rig, 'claimed-too.txt') === null);
  found.is('O9', 'a note reaches the model with the result of a patch', results[1]?.includes('NOTE-FROM-HUB') === true);
  found.is('O10', "a patch for another `*** Environment ID:` is applied here", file(rig, 'environment.txt') !== null, (results[2] ?? '').slice(0, 90));
  found.is('O10', '`*** End of File` may come before `*** Move to:`', file(rig, 'moved.txt')?.trim() === 'new' && file(rig, 'old.txt') === null, (results[3] ?? '').slice(0, 120));
  found.is('O10', "a patch's paths are trimmed", file(rig, 'spaces.txt') !== null, (results[4] ?? '').slice(0, 90));
};
