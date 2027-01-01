/** Questions that wait for a minute: O21 (an idle folder is unloaded) and O24, O15 (a tool call and an RPC call held long). */
import type { Question } from './questions.ts';
import { nap, until } from './rig.ts';

export const unload: Question = async (open, found) => {
  const rig = await open({ config: { experimental: { location_idle_timeout: '4 seconds' } }, script: () => ({ say: 'ok' }) });
  await rig.turn(await rig.session(), 'hi');
  // OpenCode looks for idle folders once a minute, so a folder with a call held open may live that long.
  const t0 = Date.now();
  let failure: { at: number; message: string } | null = null;
  while (!failure && Date.now() - t0 < 80_000) {
    await rig.rpc('hub-probe', 'watch', { ms: 20_000 }).catch((e: unknown) => (failure = { at: Date.now(), message: e instanceof Error ? e.message : String(e) }));
  }
  const ended = failure as { at: number; message: string } | null;
  found.is('O21', 'an idle folder is unloaded also while an RPC call is held', ended !== null && rig.log('cleanup').length === 1, ended ? `after ${((ended.at - t0) / 1000).toFixed(0)} s` : 'not in 80 s');
  found.is('O21', 'the held call then fails with rpc.unavailable', ended?.message.includes('rpc.unavailable') === true, ended?.message.slice(0, 160));
  const unloaded = rig.log('cleanup')[0]?.t ?? NaN;
  let answer: unknown = null;
  for (const end = Date.now() + 10_000; answer === null && Date.now() < end; await nap(50)) answer = await rig.rpc('hub-probe', 'watch', { ms: 1 }).catch(() => null);
  const again = rig.log('setup')[1];
  found.is('O21', 'calling again loads the folder', answer !== null && again !== undefined, `${(again?.t ?? NaN) - unloaded} ms after the unload`);
  found.is('O21', 'globalThis survives', again?.sharedBy === rig.log('setup')[0]?.sharedBy);
};

export const longCalls: Question = async (open, found) => {
  const rig = await open({ script: ({ tools, afterTool }) => (tools.length && !afterTool ? { call: 'probe_long', args: { ms: 62_000 } } : { say: 'ok' }) });
  const id = await rig.session();
  const turn = rig.turn(id, 'go', 80_000);
  turn.catch(() => undefined); // reported below, after the RPC call
  await until('the tool call', () => rig.log('before')[0]); // the folder is loaded then
  const watch = await rig.rpc<{ held: number }>('hub-probe', 'watch', { ms: 50_000 });
  const end = await turn;
  const last = rig.turns().at(-1)?.last ?? '';
  found.is('O24', 'a plugin tool may run for 62 s', end === 'succeeded' && last.includes('long call done'), rig.log('long').map((e) => `${String(e.ms)} ms, aborted ${String(e.aborted)}`).join());
  found.is('O15', 'an RPC call is held for 50 s without trouble', watch.held >= 50_000, `${watch.held} ms`);
};
