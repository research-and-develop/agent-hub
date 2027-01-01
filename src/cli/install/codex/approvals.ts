/**
 * Which of our hooks the user has approved in Codex. Codex skips the others without
 * a word, so install and `hub status` say it. Approving is the user's decision, made
 * in Codex: nothing here ever writes one, or says how to go around it.
 */
import path from 'node:path';

import { HOOK_COUNT, countOurs, parseHooksFile } from '../../../adapters/codex/install';
import { CODEX_HOOK, MCP_SERVER_NAME } from '../../../adapters/codex/mcpServer';
import { samePath } from '../where';
import type { InstallDeps } from '../deps';
import type { CodexApp } from './appServer';

export const hooksFile = (home: string): string => path.join(home, 'hooks.json');

export interface Approvals {
  /** Our hooks as Codex lists them. */
  listed: number;
  /** Events whose hook is new or changed since it was approved. */
  waiting: string[];
  /** Events whose hook the user switched off in Codex. */
  off: string[];
  /** Codex's own words, when it doesn't list all of ours. */
  why: string[];
}

export async function readApprovals(app: CodexApp, home: string): Promise<Approvals> {
  const { hooks, warnings } = await app.listHooks();
  const ours = hooks.filter((h) => h.server === MCP_SERVER_NAME && h.tool === CODEX_HOOK && samePath(h.sourcePath, hooksFile(home)));
  const events = (list: typeof ours) => list.map((h) => h.eventName.charAt(0).toUpperCase() + h.eventName.slice(1));
  return {
    listed: ours.length,
    waiting: events(ours.filter((h) => h.trustStatus !== 'trusted' && h.trustStatus !== 'managed')),
    off: events(ours.filter((h) => !h.enabled)),
    why: ours.length < HOOK_COUNT ? warnings : [],
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What the user should know or do, one sentence per line; empty when all is well. */
export function approvalLines({ listed, waiting, off, why }: Approvals): string[] {
  return [
    ...(listed < HOOK_COUNT ? [`Codex lists ${listed} of our ${HOOK_COUNT} hooks${why.length > 0 ? `. It says: ${why.join('; ')}` : ''}.`] : []),
    ...(waiting.length > 0
      ? [
          `${plural(waiting.length, 'hook waits', 'hooks wait')} for your approval in Codex (${waiting.join(', ')}). Until then Codex skips ${waiting.length === 1 ? 'it' : 'them'} without a message.`,
          'Open a new Codex window: it shows the hooks to review at the start. "Trust all and continue" turns them on; "Continue without trusting" leaves them off.',
        ]
      : []),
    ...(off.length > 0 ? [`${plural(off.length, 'hook is', 'hooks are')} switched off in Codex (${off.join(', ')}).`] : []),
  ];
}

/** For each call: `hub status` must not hang on a Codex that does. */
const STATUS_TIMEOUT_MS = 3_000;

/** For `hub status`: null when our hooks aren't in this Codex home, or its file can't be read. */
export async function codexHookStatus(deps: InstallDeps): Promise<string[] | null> {
  const file = hooksFile(deps.codexHome);
  try {
    if (countOurs(parseHooksFile(deps.fs.read(file).text, file)) === 0) return null;
  } catch {
    return null;
  }
  const exe = deps.codex.locate();
  if (exe === null) return ["The hub's hooks are installed for Codex, but there is no codex on PATH to ask whether they are approved."];
  let app: CodexApp | null = null;
  try {
    app = await deps.codex.open(exe, deps.codexHome, STATUS_TIMEOUT_MS);
    return approvalLines(await readApprovals(app, deps.codexHome));
  } catch (e) {
    return [`Couldn't ask Codex whether the hub's hooks are approved: ${e instanceof Error ? e.message : String(e)}.`];
  } finally {
    await app?.close();
  }
}
