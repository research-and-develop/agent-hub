/**
 * Runs a Node once and asks what it is, started the way an agent starts its
 * hooks and MCP servers: as a direct child, without a shell. chooseNode.ts
 * decides what the answer means.
 */
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';

import { findOnPath, isFile } from '../../adapters/shared/findOnPath';
import { AbsolutePath, NodeVersion, Pid, jsonText, type NodeCommand } from '../../core/schemas';
import { z } from '../../core/z';

export type NodeAnswer =
  /** Not on PATH, or no such file. */
  | { kind: 'absent' }
  /** Something is there, but it didn't answer like a Node. */
  | { kind: 'broken'; why: string }
  /** Node ran as a child of what we started (Volta's `node`, a .cmd file). */
  | { kind: 'launcher' }
  /** `real` is its executable, links resolved. */
  | { kind: 'node'; version: NodeVersion; real: string };

const ASK = ['-p', 'JSON.stringify({ version: process.versions.node, ppid: process.ppid, execPath: process.execPath })'];
const Answer = jsonText(z.object({ version: NodeVersion, ppid: Pid, execPath: AbsolutePath }));

/** An executable with every link resolved, or as given when the file system can't say. */
export function realNode(execPath: string): string {
  try {
    return realpathSync.native(execPath);
  } catch {
    return execPath;
  }
}

export interface AskSeam {
  platform?: NodeJS.Platform;
  run?: typeof spawnSync;
}

export function askNode(command: NodeCommand, cwd: string, env: NodeJS.ProcessEnv, { platform = process.platform, run = spawnSync }: AskSeam = {}): NodeAnswer {
  const file = command === 'node' ? findOnPath('node', env, platform) : isFile(command) ? command : null;
  if (file === null) return { kind: 'absent' };
  // Only cmd.exe can run these, so Node is never a direct child.
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(file)) return { kind: 'launcher' };
  const r = run(file, ASK, { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  if (r.error) return { kind: 'broken', why: r.error.message };
  const answer = Answer.safeParse(r.stdout.trim());
  if (!answer.success) return { kind: 'broken', why: `exit ${r.status}: ${`${r.stderr}\n${r.stdout}`.trim().split('\n', 1)[0] || 'no output'}` };
  if (answer.data.ppid !== process.pid) return { kind: 'launcher' };
  return { kind: 'node', version: answer.data.version, real: realNode(answer.data.execPath) };
}
