/** What a `codex queue` message does to a thread that is idle, was interrupted, or that nobody watches any more. */
import { spawn } from 'node:child_process';

import type { Question } from './questions.ts';
import { nap, until, type Rig } from './rig.ts';

/** Codex looks at its queue every 10 s: this long without a turn means it won't start one. */
const LONG_ENOUGH = 13_000;

async function queue(rig: Rig, thread: string, message: string): Promise<void> {
  const child = spawn(rig.exe, ['queue', '--thread', thread, '--message', message], { env: rig.env, cwd: rig.work, windowsHide: true, stdio: 'ignore' });
  const code = await new Promise((done) => child.once('exit', done));
  if (code !== 0) throw new Error(`codex queue exited with ${String(code)}`);
}

export const wake: Question = async (open) => {
  const rig = await open({ script: ({ last }) => ({ say: 'ok', afterMs: last.startsWith('slow') ? 5_000 : 0 }) });
  const client = await rig.client();
  const ran = (text: string) => rig.model.requests.find((r) => r.last === text);
  const comes = async (text: string) => {
    const t0 = Date.now();
    const hit = await until(text, () => ran(text), LONG_ENOUGH).catch(() => null);
    return hit ? `ran after ${((hit.at - t0) / 1000).toFixed(1)} s` : `not run within ${LONG_ENOUGH / 1000} s`;
  };
  const begin = async () => {
    const thread = await client.thread({ cwd: rig.work });
    await client.turn(thread, 'one');
    return thread;
  };
  const interrupted = async (thread: string, text: string, during: () => Promise<void>) => {
    const turnId = await client.start(thread, text);
    await until('the model request', () => ran(text));
    await during();
    await client.rpc('turn/interrupt', { threadId: thread, turnId });
    await client.ended(turnId);
  };

  const idle = async () => {
    const thread = await begin();
    await queue(rig, thread, 'wake idle');
    const result = await comes('wake idle');
    await nap(500);
    const events = rig.hooks().filter((c) => c.meta.threadId === thread).map((c) => c.event);
    return `idle thread: ${result}; its hook calls in all: ${events.join(', ')}`;
  };
  const afterInterrupt = async () => {
    const thread = await begin();
    await interrupted(thread, 'slow a', async () => undefined);
    await queue(rig, thread, 'wake after interrupt');
    const first = await comes('wake after interrupt');
    await client.turn(thread, 'next a');
    return `queued after an interrupt: ${first}; after the next normal turn: ${await comes('wake after interrupt')}`;
  };
  const beforeInterrupt = async () => {
    const thread = await begin();
    await interrupted(thread, 'slow b', () => queue(rig, thread, 'wake before interrupt'));
    const first = await comes('wake before interrupt');
    await client.turn(thread, 'next b');
    return `queued during a turn that is then interrupted: ${first}; after the next normal turn: ${await comes('wake before interrupt')}`;
  };
  const unwatched = async () => {
    const thread = await begin();
    await client.rpc('thread/unsubscribe', { threadId: thread });
    await queue(rig, thread, 'wake unwatched');
    return `thread its only client has left: ${await comes('wake unwatched')}`;
  };
  return { findings: await Promise.all([idle(), afterInterrupt(), beforeInterrupt(), unwatched()]) };
};
