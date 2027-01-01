/**
 * The edit gate for patches (PreToolUse on `apply_patch`): a patch that touches a
 * file another live agent claimed in its worktree is refused, as a whole, because
 * Codex applies it as a whole. Overlaps that don't block (a symbol claim, another
 * worktree) let it through with a note. The decision and its wording are
 * `shared/gate.ts`; this file reads the paths and builds Codex's JSON.
 *
 * `cwd` is the folder the patch applies in: for a patch inside a shell command
 * (`cd sub && apply_patch …`), Codex has already followed the `cd`.
 *
 * Best-effort: other edits by shell commands never pass here.
 */
import type { HubContext } from '../../../core/context';
import type { AgentRow } from '../../../core/db/rows';
import { decideEdits, denyPatchText, denyText, notePatchText, noteText } from '../../shared/gate';
import { patchPaths } from '../../shared/patchPaths';
import { addContext, denyTool, type HookOutput } from '../output';
import type { PreToolUsePayload } from '../payloads';

export interface PatchCall {
  payload: PreToolUsePayload;
  hub: HubContext;
  /** Whose claims don't block: the thread's session, or for a subagent its main agent's; null when there is none. */
  me: AgentRow | null;
}

export function editGate({ payload, hub, me }: PatchCall): HookOutput | null {
  const patch = payload.tool_name === 'apply_patch' ? payload.tool_input?.command : undefined;
  const paths = patch === undefined ? null : patchPaths(patch);
  if (paths === null) return null;
  const decisions = decideEdits(hub, payload.cwd, paths, me?.session_id ?? null);
  const denied = decisions.filter((d) => d.kind === 'deny');
  const noted = decisions.filter((d) => d.kind === 'note');
  const now = hub.now();
  const registered = me !== null;
  const [deny] = denied;
  if (deny) return denyTool(paths.length === 1 ? denyText(deny.file, deny.blocking, registered, now) : denyPatchText(denied, registered, now));
  const [note] = noted;
  if (note) return addContext('PreToolUse', paths.length === 1 ? noteText(note.file, note.others, now) : notePatchText(noted, now));
  return null;
}
