/** Writes what Codex really sent as fixtures: the hook calls, a model's tool call, and the handshake. */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { Rig } from './rig.ts';

/** The run's temp folder, replaced in every fixture. */
export const FIXTURE_REPO = 'C:\\work\\repo';

const kebab = (event: string) => event.replace(/[a-z](?=[A-Z])/g, '$&-').toLowerCase();

export function writeFixtures(rig: Rig, root: string, dir: string): string[] {
  const found = new Map<string, unknown>();
  for (const { m } of rig.entries()) {
    if (m?.method === 'initialize') found.set('initialize', found.get('initialize') ?? m.params);
    if (m?.method !== 'tools/call' || !m.params) continue;
    const { name, arguments: args = {}, _meta: meta = {} } = m.params;
    const whose = meta.threadId === root ? '' : 'subagent.';
    const tool = args.tool_name === undefined ? '' : `.${String(args.tool_name).replace(/^mcp__.*/, 'mcp').replace(/^collaboration/, '').replaceAll('_', '-')}`;
    const file = name === 'hook' ? `${whose}${kebab(String(args.event))}${tool}` : `${whose}model-call`;
    if (!found.has(file)) found.set(file, { arguments: args, _meta: meta });
  }
  mkdirSync(dir, { recursive: true });
  const escaped = (s: string) => JSON.stringify(s).slice(1, -1);
  for (const [name, value] of found) {
    writeFileSync(path.join(dir, `${name}.json`), `${JSON.stringify(value, null, 2).replaceAll(escaped(rig.work), escaped(FIXTURE_REPO))}\n`);
  }
  return [...found.keys()].sort();
}
