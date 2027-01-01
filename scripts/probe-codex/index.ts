/**
 * Asks the installed Codex the questions the hub's Codex adapter depends on, with
 * an isolated home, a fake model and no account. See README.md.
 * Usage: node scripts/probe-codex/index.ts [--only <name>] [--fixtures <dir>]
 */
import path from 'node:path';
import { parseArgs } from 'node:util';

import { cost, foreignStop, tooSlow } from './hooksBehaviour.ts';
import { configWrite } from './configWrite.ts';
import { writeFixtures } from './fixtures.ts';
import { hub, hubNoWake } from './hubItself.ts';
import { installItself } from './installItself.ts';
import { endings, otherEvents, sessions, subagent } from './lifecycle.ts';
import { names } from './names.ts';
import type { Question } from './questions.ts';
import { Rig, findCodex } from './rig.ts';
import { sharedProcess } from './sharedProcess.ts';
import { wake } from './wake.ts';

const { values } = parseArgs({ options: { only: { type: 'string' }, fixtures: { type: 'string' } } });
const QUESTIONS: Record<string, Question> = { subagent, sessions, endings, otherEvents, foreignStop, tooSlow, sharedProcess, configWrite, wake, names, hub, hubNoWake, install: installItself };
/** Timings, asked alone so the other questions don't disturb them. */
const ALONE: Record<string, Question> = { cost };

const codex = findCodex();
const say = (line: string) => process.stdout.write(`${line}\n`);
say(`codex ${codex.version} (${codex.exe})`);
let failed = false;

async function ask([name, question]: [string, Question]): Promise<void> {
  const rigs: Rig[] = [];
  const t0 = Date.now();
  try {
    const answer = await question(async (options) => {
      const rig = await Rig.open(codex.exe, options);
      rigs.push(rig);
      return rig;
    });
    say(`\n${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)\n${answer.findings.map((f) => `  - ${f}`).join('\n')}`);
    if (values.fixtures !== undefined && answer.fixtures && answer.root !== undefined) {
      say(`  fixtures: ${writeFixtures(answer.fixtures, answer.root, path.join(values.fixtures, codex.version)).join(', ')}`);
    }
  } catch (e) {
    failed = true;
    say(`\n${name}: FAILED: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await Promise.all(rigs.map((r) => r.close()));
  }
}

const chosen = (set: Record<string, Question>) => Object.entries(set).filter(([name]) => values.only === undefined || name === values.only);
await Promise.all(chosen(QUESTIONS).map(ask));
for (const q of chosen(ALONE)) await ask(q);
process.exitCode = failed ? 1 : 0;
