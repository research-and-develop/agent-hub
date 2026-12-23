/** Not one of F0's seven: does `config/batchWrite` keep the user's comments, and does `hooks/list` tell approved from not? */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { Question } from './questions.ts';

interface HooksList {
  data: { hooks: { eventName: string; trustStatus: string }[] }[];
}

export const configWrite: Question = async (open) => {
  const rig = await open({ script: () => ({ say: 'ok' }) });
  const file = path.join(rig.home, 'config.toml');
  const mark = '# a comment of the user';
  writeFileSync(file, `${mark}\n${readFileSync(file, 'utf8')}${mark}, at the end\n`);
  const client = await rig.client();
  const value = { command: process.execPath, args: ['mcp.js'], tool_timeout_sec: 150 };
  await client.rpc('config/batchWrite', { edits: [{ keyPath: 'mcp_servers.agent-hub', value, mergeStrategy: 'replace' }] });
  const after = readFileSync(file, 'utf8');
  const { data } = await client.rpc<HooksList>('hooks/list', { cwds: [rig.work] });
  return {
    findings: [
      `the entry was written: ${after.includes('[mcp_servers.agent-hub]') && after.includes('tool_timeout_sec = 150')}, comments kept: ${after.split(mark).length - 1} of 2`,
      `hooks/list: ${data.flatMap((d) => d.hooks).map((h) => `${h.eventName}=${h.trustStatus}`).join(', ')}`,
    ],
  };
};
