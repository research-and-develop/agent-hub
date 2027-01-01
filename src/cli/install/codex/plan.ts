/** What install and uninstall do to Codex's hooks.json, and how the plan says it. */
import { countOurs, hooksText, isEmptyFile, movedHooks, parseHooksFile, sameHooks, type JsonObject } from '../../../adapters/codex/install';
import type { InstallDeps } from '../deps';
import type { FileSnapshot } from '../settingsFile';
import { hooksFile } from './approvals';

export interface HooksPlan {
  file: string;
  seen: FileSnapshot;
  next: JsonObject;
  /** Hooks of ours before and after. */
  before: number;
  after: number;
  /** Hooks of the user that Codex will ask to approve again. */
  moved: number;
  action: 'write' | 'remove' | 'none';
}

export function planHooks(deps: InstallDeps, edit: (doc: JsonObject) => JsonObject): HooksPlan {
  const file = hooksFile(deps.codexHome);
  const seen = deps.fs.read(file);
  const doc = parseHooksFile(seen.text, file);
  const next = edit(doc);
  const action = sameHooks(doc, next) ? 'none' : isEmptyFile(next) ? 'remove' : 'write';
  return { file, seen, next, before: countOurs(doc), after: countOurs(next), moved: movedHooks(doc, next), action };
}

export function applyHooks(deps: InstallDeps, plan: HooksPlan): void {
  if (plan.action === 'write') deps.fs.write(plan.file, hooksText(plan.next), plan.seen);
  else if (plan.action === 'remove') deps.fs.remove(plan.file, plan.seen);
}

export function hooksSummary({ file, action, before, after }: HooksPlan): string {
  if (action === 'none') return `${file}: ${after === 0 ? 'none of ours' : 'unchanged'}`;
  if (action === 'remove') return `${file}: remove ${before} hook(s) of ours; the file is then empty and is deleted (kept as .bak)`;
  if (after === 0) return `${file}: remove ${before} hook(s) of ours`;
  return `${file}: ${before === 0 ? `add ${after} hooks` : `update our hooks (${before} there, ${after} after)`}`;
}

export const movedNote = ({ moved }: HooksPlan): string[] =>
  moved === 0 ? [] : [`note: ${moved} hook(s) of yours shared a group with ours and move up, so Codex asks you to approve them again.`];
