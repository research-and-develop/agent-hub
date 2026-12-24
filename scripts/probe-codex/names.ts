/**
 * H1: does Codex share a thread's name (`/rename`), where, how fast, and who may set it?
 * Not in a hook: the fields of every hook's input and answer are in Codex's source
 * (`codex-rs/hooks/schema/generated/`), and none is a name.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { visible } from './lifecycle.ts';
import type { Question } from './questions.ts';
import { nap, until, type AppServer, type Rig } from './rig.ts';

const NAME = 'Fix the login bug!';
const lines = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
const nameOf = async (client: AppServer, threadId: string) => (await client.rpc<{ thread: { name?: string | null } }>('thread/read', { threadId, includeTurns: false })).thread.name ?? null;
const setName = (client: AppServer, threadId: string, name: string) => client.rpc('thread/name/set', { threadId, name });
const indexed = (rig: Rig, threadId: string) =>
  lines(path.join(rig.home, 'session_index.jsonl')).map((l) => JSON.parse(l) as { id: string; thread_name: string }).filter((e) => e.id === threadId).map((e) => e.thread_name);

export const names: Question = async (open) => {
  const rig = await open({ script: ({ turn }) => (turn === 1 ? visible : { say: 'ok' }) });
  const findings: string[] = [];
  const a = await rig.client();
  const thread = await a.thread({ cwd: rig.work });
  await a.turn(thread, 'please fix the login');
  await nap(1_000);
  findings.push(`without a rename: thread/read says ${JSON.stringify(await nameOf(a, thread))}, session_index.jsonl has ${JSON.stringify(indexed(rig, thread))}`);

  const t0 = Date.now();
  await setName(a, thread, NAME);
  await until('the index line', () => indexed(rig, thread).length > 0, 5_000).catch(() => undefined);
  findings.push(`renamed: session_index.jsonl has ${JSON.stringify(indexed(rig, thread))} after ${Date.now() - t0} ms`);
  await a.turn(thread, 'again');
  await a.turn(thread, 'and again');
  findings.push(`the name is in what an MCP server gets: ${rig.entries().some((e) => JSON.stringify(e).includes(NAME))}`);

  const t1 = Date.now();
  const b = await rig.client();
  const ready = Date.now() - t1;
  const other = await nameOf(b, thread);
  findings.push(`a second app-server on this home reads ${JSON.stringify(other)}: ready after ${ready} ms, answered after ${Date.now() - t1} ms`);
  await setName(b, thread, 'set-elsewhere');
  await nap(1_000);
  findings.push(`set by that second one: the first reads ${JSON.stringify(await nameOf(a, thread))}, and was told: ${a.notices.some((n) => n.method === 'thread/name/updated' && JSON.stringify(n.params).includes('set-elsewhere'))}; index ${JSON.stringify(indexed(rig, thread))}`);

  const fork = await a.thread({ threadId: thread }, 'fork');
  await a.turn(fork, 'in the fork');
  findings.push(`a fork is called ${JSON.stringify(await nameOf(a, fork))}, index ${JSON.stringify(indexed(rig, fork))}`);
  const cleared = await setName(a, thread, '').then(async () => JSON.stringify(await nameOf(a, thread)), (e: unknown) => `refused (${e instanceof Error ? e.message : String(e)})`);
  findings.push(`an empty name: ${cleared}, index ${JSON.stringify(indexed(rig, thread))}`);
  return { findings };
};
