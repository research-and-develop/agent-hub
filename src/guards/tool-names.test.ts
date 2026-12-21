/**
 * Tool names in text. Agents act on the names they read in tool results,
 * errors, the server instructions, hook output and `hub wait`, so:
 *
 * 1. The `TOOL` map (`core/toolNames.ts`) and the registered tools agree, and
 *    every name carries the `hub_` prefix.
 * 2. Every `hub_<name>` in code is a real tool (a typo or a stale rename fails).
 * 3. Outside tests, no text names a tool without its prefix ("call inbox",
 *    "answer with reply", `who_owns`): use `${TOOL.x}`.
 */
import { describe, expect, it } from 'vitest';

import { TOOL } from '../core/toolNames';
import { TOOLS } from '../mcp/tools';
import { SRC, isTestFile, listTsFiles, readCode, rel } from './sourceFiles';

const NAMES = new Set<string>(Object.values(TOOL));
const BARE_MULTIWORD = /\b(?:who_owns|check_conflicts|list_agents|read_messages)\b/;
const BARE_IN_PROSE = /\b(?:call|with|use|run)\s+(?:register|claim|release|send|ask|reply|withdraw|inbox)\b/i;

const lineHits = (code: string, test: (line: string) => boolean) =>
  code.split('\n').flatMap((line, i) => (test(line) ? [`${i + 1}: ${line.trim()}`] : []));

describe('tool names', () => {
  it('the TOOL map is exactly the registered tools, all prefixed hub_', () => {
    expect(TOOLS.map((t) => t.name).sort()).toEqual([...NAMES].sort());
    for (const name of NAMES) expect(name).toMatch(/^hub_[a-z]+(?:_[a-z]+)*$/);
  });

  it.each(listTsFiles(SRC).map((f) => [rel(f), f]))('%s names only real tools', (_rel, file) => {
    const code = readCode(file);
    const unknown = [...code.matchAll(/\bhub_[a-z]+(?:_[a-z]+)*\b/g)].map((m) => m[0]).filter((n) => !NAMES.has(n));
    expect(unknown, 'a hub_ name that is not a tool: fix it or use TOOL.x').toEqual([]);
    if (isTestFile(file)) return;
    const bare = lineHits(code, (l) => BARE_MULTIWORD.test(l) || BARE_IN_PROSE.test(l));
    expect(bare, 'name tools through TOOL (core/toolNames.ts), never bare').toEqual([]);
  });

  it.each([
    ['call inbox.', true],
    ['answer with reply (as of …)', true],
    ['use ask instead', true],
    ['see who_owns', true],
    ['call hub_inbox.', false],
    ['ask who owns it', false],
    ['Claim what you work on', false],
  ])('the bare-name detector on %j → %s', (text, flagged) => {
    expect(BARE_MULTIWORD.test(text) || BARE_IN_PROSE.test(text)).toBe(flagged);
  });
});
