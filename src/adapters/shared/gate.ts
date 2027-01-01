/**
 * The edit gate's decision per file, and its wording for one file or for a patch
 * of several. The policy is core's (`claims/gate.ts`); this finds the file's repo
 * path and words the answer. The
 * file's own repo decides which claims count (found by walking up from the file,
 * never by git), not the session's cwd: an agent registered in one repo may edit
 * a file in another.
 */
import path from 'node:path';

import { givenTask } from '../../core/agents/task';
import { editFullPath, editRepoPath } from '../../core/claims/editPath';
import { gateClaimsAt, gateVerdict, type EditPlace, type GateClaim } from '../../core/claims/gate';
import type { HubContext } from '../../core/context';
import { isHubError } from '../../core/errors';
import { inFuture } from '../../core/format';
import { projectFromDirs } from '../../core/project';
import { targetKey, type AbsolutePath, type RepoPath, type SessionId } from '../../core/schemas';
import { TOOL } from '../../core/toolNames';
import { cleanUntrusted } from './framing';

export const GATE_TEXT_MAX = 600;
/** Holder or file lines shown at most; the rest become "+N more". */
const SHOWN_MAX = 3;

const cutTo = (text: string, max: number) => {
  const points = [...text];
  return points.length <= max ? text : `${points.slice(0, max - 1).join('')}…`;
};
const len = (text: string) => [...text].length;

/** Expiry and claim first, so a cut line loses the task before anything else. */
function holderLine(c: GateClaim, now: number): string {
  const { claim } = c;
  const where = c.sameWorktree ? '' : ', in another worktree';
  const task = givenTask(claim.agent_task);
  return (
    `- agent \`${claim.agent_name}\` claimed \`${cleanUntrusted(targetKey(claim.target_key), 60)}\` (expires ${inFuture(claim.expires_at, now)}${where}): ` +
    `"${cleanUntrusted(claim.reason, 80)}"${task === null ? '' : `; task "${cleanUntrusted(task, 50)}"`}`
  );
}

const more = (n: number) => `- +${n} more`;

/**
 * Head, then up to `max` holder lines while they fit in GATE_TEXT_MAX (the
 * first always, cut if need be; room is kept for the "+N more" line), then
 * the tail, which is never cut: it carries the ways forward.
 */
function fitted(head: string, lines: string[], tail: string, max: number): string {
  const room = GATE_TEXT_MAX - len(head) - len(tail) - 2;
  const body: string[] = [];
  let used = 0;
  for (const [i, line] of lines.entries()) {
    const rest = lines.length - i - 1;
    const sep = body.length > 0 ? 1 : 0;
    const left = room - used - sep - (rest > 0 ? len(more(rest)) + 1 : 0);
    if (body.length > 0 && (body.length >= max || len(line) > left)) {
      body.push(more(lines.length - i));
      break;
    }
    const shown = cutTo(line, Math.max(left, 20));
    body.push(shown);
    used += sep + len(shown);
  }
  return [head, ...body, tail].join('\n');
}

/** The ways forward after a refusal; `files`: how many were refused. */
function waysForward(blocking: GateClaim[], files: number, registered: boolean): string {
  const names = [...new Set(blocking.map((c) => c.claim.agent_name))];
  const owners = `\`${names[0]}\`${names.length > 1 ? ' or the other holders' : ''}`;
  const [it, each] = files === 1 ? ['it', 'it'] : ['them', 'each'];
  const ways =
    `ask ${owners} first (${TOOL.ask}), or, if you must change ${it} too, claim ${each} yourself with ${TOOL.claim} ` +
    `(allowOverlap: true) and tell them; then retry.`;
  return registered ? `To go ahead: ${ways}` : `You aren't registered: register first (${TOOL.register}). Then ${ways}`;
}

export function denyText(file: RepoPath, blocking: GateClaim[], registered: boolean, now: number): string {
  const head = `agent-hub: edit refused: \`${cleanUntrusted(file, 80)}\` is claimed by another live agent in this worktree:`;
  return fitted(head, blocking.map((c) => holderLine(c, now)), waysForward(blocking, 1, registered), SHOWN_MAX);
}

export function noteText(file: RepoPath, others: GateClaim[], now: number): string {
  const head = `agent-hub: heads-up, other agents' claims overlap \`${cleanUntrusted(file, 80)}\`:`;
  const tail = `The edit goes through. If it touches their part, check with them (${TOOL.ask}).`;
  return fitted(head, others.map((c) => holderLine(c, now)), tail, SHOWN_MAX);
}

/** One file of a patch: its first holder; the file comes first, so a cut line still names it. */
function fileLine(file: RepoPath, claims: GateClaim[], now: number): string {
  const [first] = claims;
  if (first === undefined) return '';
  const { claim } = first;
  const target = targetKey(claim.target_key);
  const as = target === file ? '' : ` as \`${cleanUntrusted(target, 60)}\``;
  const others = claims.length > 1 ? ` and ${claims.length - 1} more` : '';
  const where = first.sameWorktree ? '' : ', in another worktree';
  return (
    `- \`${cleanUntrusted(file, 80)}\`: claimed by agent \`${claim.agent_name}\`${as}${others} (expires ${inFuture(claim.expires_at, now)}${where}): ` +
    `"${cleanUntrusted(claim.reason, 60)}"`
  );
}

/** A patch of several files, refused as a whole because of `denied`. */
export function denyPatchText(denied: DeniedEdit[], registered: boolean, now: number): string {
  const head = `agent-hub: patch refused, none of it was applied: other live agents claimed ${denied.length} of its files:`;
  const tail = waysForward(denied.flatMap((d) => d.blocking), denied.length, registered);
  return fitted(head, denied.map((d) => fileLine(d.file, d.blocking, now)), tail, SHOWN_MAX);
}

export function notePatchText(noted: NotedEdit[], now: number): string {
  const head = `agent-hub: heads-up, other agents' claims overlap ${noted.length} of this patch's files:`;
  const tail = `The patch goes through. If it touches their part, check with them (${TOOL.ask}).`;
  return fitted(head, noted.map((n) => fileLine(n.file, n.others, now)), tail, SHOWN_MAX);
}

/** The project and worktree of a file in `folder`; null outside a repo, in a bare one, or in a home-folder repo. */
function repoOf(ctx: HubContext, folder: string): EditPlace | null {
  try {
    const dirs = ctx.gitDirsAt(folder);
    const project = projectFromDirs(dirs);
    return dirs.worktree === null || project === null ? null : { project, worktree: dirs.worktree };
  } catch (e) {
    if (isHubError(e) && e.code === 'NOT_A_GIT_REPO') return null;
    throw e;
  }
}

export interface NotedEdit {
  kind: 'note';
  file: RepoPath;
  others: GateClaim[];
}
export interface DeniedEdit {
  kind: 'deny';
  file: RepoPath;
  blocking: GateClaim[];
}
export type EditDecision = NotedEdit | DeniedEdit;

/**
 * What the claims say about editing each of `raws` (as the tool got them,
 * relative to `cwd`), one decision per file, only for files there is something to
 * say about. A repo is looked up once per folder and its claims are read once, so
 * a patch of 1,000 files stays cheap.
 */
export function decideEdits(ctx: HubContext, cwd: AbsolutePath, raws: readonly string[], me: SessionId | null): EditDecision[] {
  const places = new Map<string, EditPlace | null>(); // by folder
  const claimsIn = new Map<string, ReturnType<typeof gateClaimsAt>>(); // by worktree, which has one project
  const seen = new Set<string>();
  const decisions: EditDecision[] = [];
  for (const raw of raws) {
    const full = editFullPath(cwd, raw);
    if (full === null || seen.has(full)) continue;
    seen.add(full);
    const folder = path.dirname(full);
    let where = places.get(folder);
    if (where === undefined) places.set(folder, (where = repoOf(ctx, folder)));
    const file = where && editRepoPath(cwd, raw, where.worktree);
    if (!where || !file) continue;
    let claims = claimsIn.get(where.worktree);
    if (!claims) claimsIn.set(where.worktree, (claims = gateClaimsAt(ctx, me, where)));
    const verdict = gateVerdict(claims(file), me);
    if (verdict.kind === 'note') decisions.push({ kind: 'note', file, others: verdict.others });
    else if (verdict.kind === 'deny') decisions.push({ kind: 'deny', file, blocking: verdict.blocking });
  }
  return decisions;
}

/** `decideEdits` for one file; null: nothing to say. */
export function decideEdit(ctx: HubContext, cwd: AbsolutePath, raw: string, me: SessionId | null): EditDecision | null {
  return decideEdits(ctx, cwd, [raw], me)[0] ?? null;
}
