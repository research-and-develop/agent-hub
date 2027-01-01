/**
 * Asks the installed OpenCode the questions the hub's OpenCode adapter depends on,
 * with an isolated home, a fake model and no account. See README.md.
 * Usage: node scripts/probe-opencode/index.ts [--only <name>] [--slow] [--windows <folder of node-pty>]
 */
import { parseArgs } from 'node:util';

import { edits, patches } from './edits.ts';
import { hub } from './hub.ts';
import { child, folders, reload } from './places.ts';
import { Findings, type Question } from './questions.ts';
import { Rig, findOpenCode, nap, versionOf } from './rig.ts';
import { rpc, tools } from './rpc.ts';
import { longCalls, unload } from './slow.ts';
import { machines, move, sideThreads, subagents } from './sessions.ts';
import { compaction, hooks, wake } from './turns.ts';
import { windows } from './windows.ts';

const { values } = parseArgs({ options: { only: { type: 'string' }, slow: { type: 'boolean', default: false }, windows: { type: 'string' } } });
const QUESTIONS: Record<string, Question> = { wake, hooks, compaction, folders, reload, edits, patches, subagents, sideThreads, machines, move, rpc, tools, hub };
/** Each waits for a minute or so. */
const SLOW: Record<string, Question> = { unload, longCalls };
/** Real windows, which need a terminal library. */
const WINDOWS: Record<string, Question> = { windows: windows(values.windows) };
/** Timings, asked alone so the other questions don't disturb them. */
const ALONE: Record<string, Question> = { child };
/** So many questions at once; each runs an OpenCode server or two. */
const AT_ONCE = 5;

const all = { ...QUESTIONS, ...SLOW, ...WINDOWS, ...ALONE };
if (values.only !== undefined && !Object.hasOwn(all, values.only)) throw new Error(`no question "${values.only}"; there are: ${Object.keys(all).join(', ')}`);

const say = (line: string) => process.stdout.write(`${line}\n`);
const began = Date.now();
const exe = findOpenCode();
say(`opencode ${versionOf(exe)} (${exe})`);
const failed: string[] = [];
let interrupted = false;

async function ask([name, question]: [string, Question]): Promise<void> {
  if (interrupted) return;
  const rigs: Rig[] = [];
  const found = new Findings();
  const t0 = Date.now();
  try {
    await question(async (options) => {
      if (interrupted) throw new Error('interrupted');
      const rig = await Rig.open(exe, options);
      rigs.push(rig);
      return rig;
    }, found);
  } catch (e) {
    found.failed++;
    found.lines.push(`FAILED: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    for (const closed of await Promise.allSettled(rigs.map((rig) => rig.close()))) if (closed.status === 'rejected') found.also(`could not clean up: ${String(closed.reason)}`);
  }
  if (found.failed > 0) failed.push(name);
  say(`\n${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)\n${found.lines.map((l) => `  ${l}`).join('\n')}`);
}

const chosen = (set: Record<string, Question>) => Object.entries(set).filter(([name]) => values.only === undefined || name === values.only);
const waiting = [...(values.slow || values.only !== undefined ? chosen(SLOW) : []), ...chosen(WINDOWS), ...chosen(QUESTIONS)];
const worker = async () => {
  for (let next = waiting.shift(); next; next = waiting.shift()) await ask(next);
};
const asked = Promise.all(Array.from({ length: AT_ONCE }, worker));
process.once('SIGINT', () => {
  interrupted = true;
  const ended = Promise.allSettled([...Rig.live].map((rig) => rig.close())).then(() => Promise.race([asked, nap(20_000)]));
  void ended.then(() => process.exit(130));
});
await asked;
for (const q of chosen(ALONE)) await ask(q);
const verdict = failed.length === 0 ? 'every fact holds' : `NOT as expected: ${failed.join(', ')}`;
// The terminal library keeps a worker alive, so the process doesn't end by itself after --windows.
process.stdout.write(`\n${verdict} (${((Date.now() - began) / 1000).toFixed(1)} s)\n`, () => process.exit(failed.length === 0 ? 0 : 1));
