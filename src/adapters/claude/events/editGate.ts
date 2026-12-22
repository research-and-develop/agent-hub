/**
 * H5 — the edit gate (PreToolUse on Edit, Write, MultiEdit, NotebookEdit):
 * an edit to a file another live agent claimed in this worktree is denied,
 * naming the holder, the claim, its reason and expiry, and the two ways
 * forward (ask the owner, or claim it yourself with allowOverlap). Overlaps
 * that don't block (a symbol claim, another worktree) let the edit through
 * with a note. The policy is core's (`claims/gate.ts`); this file finds the
 * path and words the answer. The file's own repo decides which claims count
 * (found by walking up from the file, never by git), not the session's cwd:
 * an agent registered in one repo may edit a file in another.
 *
 * Best-effort: edits through Bash never pass here. Never emits "allow" (that
 * would skip Claude Code's own permission prompt).
 */
import path from 'node:path';

import { editFullPath, editRepoPath } from '../../../core/claims/editPath';
import { gateClaims, gateVerdict, type GateClaim } from '../../../core/claims/gate';
import type { HubContext } from '../../../core/context';
import { isHubError } from '../../../core/errors';
import { inFuture } from '../../../core/format';
import { projectFromDirs } from '../../../core/project';
import { targetKey, type ProjectId, type RepoPath } from '../../../core/schemas';
import { TOOL } from '../../../core/toolNames';
import { addContext, cleanUntrusted, denyTool, type HookOutput } from '../output';
import type { PreToolUsePayload } from '../payloads';
import type { ClaudeHookCall } from './index';

export const GATED_TOOLS: ReadonlySet<string> = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
export const GATE_TEXT_MAX = 600;
/** Holder lines shown at most; the rest become "+N more". */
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
  return (
    `- agent \`${claim.agent_name}\` claimed \`${cleanUntrusted(targetKey(claim.target_key), 60)}\` (expires ${inFuture(claim.expires_at, now)}${where}): ` +
    `"${cleanUntrusted(claim.reason, 80)}"; task "${cleanUntrusted(claim.agent_task, 50)}"`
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

export function denyText(file: RepoPath, blocking: GateClaim[], registered: boolean, now: number): string {
  const names = [...new Set(blocking.map((c) => c.claim.agent_name))];
  const owners = `\`${names[0]}\`${names.length > 1 ? ' or the other holders' : ''}`;
  const head = `agent-hub: edit refused: \`${cleanUntrusted(file, 80)}\` is claimed by another live agent in this worktree:`;
  const ways =
    `ask ${owners} first (${TOOL.ask}), or, if you must change it too, claim it yourself with ${TOOL.claim} ` +
    `(allowOverlap: true) and tell them; then retry.`;
  const tail = registered ? `To go ahead: ${ways}` : `You aren't registered: register first (${TOOL.register}). Then ${ways}`;
  return fitted(head, blocking.map((c) => holderLine(c, now)), tail, SHOWN_MAX);
}

export function noteText(file: RepoPath, others: GateClaim[], now: number): string {
  const head = `agent-hub: heads-up, other agents' claims overlap \`${cleanUntrusted(file, 80)}\`:`;
  const tail = `The edit goes through. If it touches their part, check with them (${TOOL.ask}).`;
  return fitted(head, others.map((c) => holderLine(c, now)), tail, SHOWN_MAX);
}

/** The edited file's project and worktree; null outside a repo, in a bare one, or in a home-folder repo. */
function repoOf(ctx: HubContext, full: string): { project: ProjectId; worktree: string } | null {
  try {
    const dirs = ctx.gitDirsAt(path.dirname(full));
    const project = projectFromDirs(dirs);
    return dirs.worktree === null || project === null ? null : { project, worktree: dirs.worktree };
  } catch (e) {
    if (isHubError(e) && e.code === 'NOT_A_GIT_REPO') return null;
    throw e;
  }
}

export function editGate(call: ClaudeHookCall<PreToolUsePayload>): HookOutput | null {
  const { payload, ctx, session } = call;
  if (!ctx || !GATED_TOOLS.has(payload.tool_name)) return null;
  const raw = payload.tool_input?.file_path ?? payload.tool_input?.notebook_path;
  if (!raw) return null;
  const full = editFullPath(payload.cwd, raw);
  const where = full === null ? null : repoOf(ctx, full);
  if (where === null) return null;
  const file = editRepoPath(payload.cwd, raw, where.worktree);
  if (file === null) return null;
  const me = session?.agent.session_id ?? null;
  const verdict = gateVerdict(gateClaims(ctx, file, me, where), me);
  const now = ctx.now();
  switch (verdict.kind) {
    case 'allow':
      return null;
    case 'note':
      return addContext('PreToolUse', noteText(file, verdict.others, now));
    case 'deny':
      return denyTool(denyText(file, verdict.blocking, session !== null, now));
  }
}
