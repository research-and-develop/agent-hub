/** O15, O18: the window part's RPC, called over HTTP as a window calls it, and tools that arrive late. */
import type { Question } from './questions.ts';
import { nap, until } from './rig.ts';

export const rpc: Question = async (open, found) => {
  const rig = await open({ script: () => ({ say: 'ok' }) });
  await rig.turn(await rig.session(), 'hi');
  const { held } = await rig.rpc<{ held: number }>('hub-probe', 'watch', { ms: 3_000 });
  found.is('O15', 'an RPC call is held open as long as the plugin likes', held >= 3_000, `${held} ms; 50 s with --slow`);

  const watching = () => rig.log('watch').length;
  const n = watching();
  const gone = new AbortController();
  const call = rig.rpc('hub-probe', 'watch', { ms: 30_000, window: 1, sessions: ['ses_x'] }, { signal: gone.signal }).catch(() => undefined);
  await until('the call', () => watching() > n);
  const t0 = Date.now();
  gone.abort();
  await call;
  const over = await until('its signal', () => rig.log('watch-over').find((e) => e.aborted === true), 5_000).catch(() => null);
  found.is('O15', "the call's signal fires when the caller goes away", over !== null, over ? `${Math.max(0, over.t - t0)} ms after` : 'not in 5 s');

  const t1 = Date.now();
  let refusals = 0;
  let why = '';
  const loaded = await (async () => {
    for (; Date.now() - t1 < 10_000; await nap(50)) {
      try {
        return await rig.rpc('hub-probe', 'watch', { ms: 1 }, { dir: rig.work2 });
      } catch (e) {
        refusals++;
        why = e instanceof Error ? e.message : String(e);
      }
    }
    return null;
  })();
  found.is('O16', "a call for a folder that isn't loaded loads it", loaded !== null, `answered after ${Date.now() - t1} ms, ${refusals} refusals${why ? `: ${why.slice(0, 120)}` : ''}`);
};

export const tools: Question = async (open, found) => {
  const late = async (waitForTool: boolean) => {
    const rig = await open({ plugin: { lateToolMs: 1_500, waitForTool }, script: () => ({ say: 'ok' }) });
    await rig.turn(await rig.session(), 'hi');
    return rig.turns()[0]?.tools.includes('probe_late');
  };
  const [not, waited] = await Promise.all([late(false), late(true)]);
  found.is('O18', "a tool added after the turn's first step began is not in its first request", not === false);
  found.is('O18', 'waiting for it in the prompt hook is enough', waited === true);
};
