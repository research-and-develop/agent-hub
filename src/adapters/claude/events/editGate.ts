/**
 * H5 — the edit gate (PreToolUse on Edit, Write, MultiEdit, NotebookEdit):
 * an edit to a file another live agent claimed in this worktree is denied,
 * naming the holder, the claim, its reason and expiry, and the two ways
 * forward (ask the owner, or claim it yourself with allowOverlap). Overlaps
 * that don't block (a symbol claim, another worktree) let the edit through
 * with a note. The decision and its wording are `shared/gate.ts`; this file
 * reads the path from the payload and builds Claude's JSON.
 *
 * Best-effort: edits through Bash never pass here. Never emits "allow" (that
 * would skip Claude Code's own permission prompt).
 */
import { decideEdit, denyText, noteText } from '../../shared/gate';
import { addContext, denyTool, type HookOutput } from '../output';
import type { PreToolUsePayload } from '../payloads';
import type { ClaudeHookCall } from './index';

export const GATED_TOOLS: ReadonlySet<string> = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

export function editGate(call: ClaudeHookCall<PreToolUsePayload>): HookOutput | null {
  const { payload, ctx, session } = call;
  if (!ctx || !GATED_TOOLS.has(payload.tool_name)) return null;
  const raw = payload.tool_input?.file_path ?? payload.tool_input?.notebook_path;
  if (!raw) return null;
  const decision = decideEdit(ctx, payload.cwd, raw, session?.agent.session_id ?? null);
  if (decision === null) return null;
  const now = ctx.now();
  return decision.kind === 'note'
    ? addContext('PreToolUse', noteText(decision.file, decision.others, now))
    : denyTool(denyText(decision.file, decision.blocking, session !== null, now));
}
