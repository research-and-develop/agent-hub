/** F0 questions 4, 6 and 7: another hook that holds the turn, what a hook costs, and a hook that is too slow. */
import { visible } from './lifecycle.ts';
import type { Question } from './questions.ts';
import { nap, until, type Rig } from './rig.ts';

export const foreignStop: Question = async (open) => {
  const foreign = { hooks: [{ type: 'mcp_tool', server: 'probe', tool: 'hook', timeout: 10, input: { event: 'ForeignStop' } }] };
  const rig = await open({
    extraHooks: { Stop: [foreign] },
    behaviour: { ForeignStop: { output: { decision: 'block', reason: 'keep going' }, once: true } },
    script: ({ turn }) => (turn === 1 ? visible : { say: 'done' }),
  });
  const client = await rig.client();
  const thread = await client.thread({ cwd: rig.work });
  await client.turn(thread, 'go');
  await nap(500);
  const calls = rig.hooks();
  const t0 = calls.find((c) => c.event === 'Stop')?.t ?? 0;
  const line = calls.filter((c) => c.t >= t0 - 5).map((c) => `${c.event}${c.event === 'Stop' ? `(active=${String(c.args.stop_hook_active)})` : ''} +${c.t - t0} ms`);
  const turns = new Set(calls.filter((c) => c.args.turn_id !== undefined).map((c) => c.args.turn_id));
  return { findings: [`from the first Stop on: ${line.join(', ')}`, `turn ids used: ${turns.size}`] };
};

const CALLS = 25;
const ROUNDS = 3;
const at = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0;

/** Time from one model request to the next, which spans exactly one tool call. */
async function perCall(rig: Rig, thread: string, turn: (text: string) => Promise<unknown>): Promise<number[]> {
  const from = rig.model.requests.length;
  await turn('go');
  const mine = rig.model.requests.slice(from).filter((r) => r.thread === thread);
  return mine.slice(1).map((r, i) => r.at - (mine[i]?.at ?? r.at));
}

export const cost: Question = async (open) => {
  const seen = new Map<string, number>();
  const script = ({ thread }: { thread: string }) => {
    const n = (seen.get(thread) ?? 0) + 1;
    seen.set(thread, n);
    return n % (CALLS + 1) === 0 ? { say: 'done' } : visible;
  };
  const sides = await Promise.all(
    [['PostToolUse'], []].map(async (events) => {
      const rig = await open({ events, script });
      const client = await rig.client();
      const thread = await client.thread({ cwd: rig.work });
      const run = () => perCall(rig, thread, (text) => client.turn(thread, text));
      await run(); // warm up
      return { run, times: [] as number[] };
    }),
  );
  for (let round = 0; round < ROUNDS; round++) for (const side of sides) side.times.push(...(await side.run()));
  const [on, off] = sides.map((s) => s.times.sort((x, y) => x - y));
  if (!on || !off) throw new Error('no timings');
  return {
    findings: [
      `per tool call with the hook: median ${at(on, 0.5)} ms, p95 ${at(on, 0.95)} ms; without: median ${at(off, 0.5)} ms, p95 ${at(off, 0.95)} ms (${on.length} calls each, alternating)`,
      `added: median ${at(on, 0.5) - at(off, 0.5)} ms, p95 ${at(on, 0.95) - at(off, 0.95)} ms (the probe server answers at once)`,
    ],
  };
};

export const tooSlow: Question = async (open) => {
  const rig = await open({ hookTimeoutS: 1, behaviour: { PostToolUse: { delayMs: 3_000, output: { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'TOO-LATE' } } } }, script: ({ turn }) => (turn === 0 ? visible : { say: 'done' }) });
  const client = await rig.client();
  const thread = await client.thread({ cwd: rig.work });
  await client.turn(thread, 'go');
  const call = rig.hooks('PostToolUse')[0];
  if (!call) throw new Error('PostToolUse never ran');
  await until('the late answer', () => rig.entries().find((e) => e.ev === 'answered' && e.id === call.id));
  await client.turn(thread, 'again');
  const cancel = rig.entries().find((e) => e.m?.method === 'notifications/cancelled');
  const next = rig.model.requests.find((r) => r.at > call.t);
  return {
    findings: [
      `the turn went on ${(next?.at ?? 0) - call.t} ms after the hook call (timeout 1000 ms)`,
      cancel ? `cancelled ${cancel.t - call.t} ms after the call: ${JSON.stringify(cancel.m?.params)} (the call's id was ${String(call.id)})` : 'no notifications/cancelled',
      `the late text reached the model: ${rig.model.requests.some((r) => JSON.stringify(r.body).includes('TOO-LATE'))}`,
      `the server is still the same process: ${rig.hooks().at(-1)?.pid === call.pid}`,
    ],
  };
};
