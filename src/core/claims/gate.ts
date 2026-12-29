/**
 * The edit gate's policy, harness-agnostic: may this session write this
 * file now? Read-only and sweep-free (it runs in a hook, which reads
 * liveness and never writes it): claims of holders that fail the sweep's
 * liveness rule are ignored, not ended.
 *
 *   another live agent's file/dir claim, same worktree  → deny
 *   other overlaps (a symbol claim, another worktree)   → allow, with a note
 *   your own overlapping file/dir claim                 → allow (allowOverlap
 *                                                         is how you got it)
 *   your own symbol claim only                          → no unlock: a symbol
 *                                                         doesn't cover the file
 *   nothing claimed, or not registered and unclaimed    → allow
 *
 * Paths compare case-insensitively on Windows (both sides lowercased before
 * `targetsOverlap`, which compares exactly), as do worktrees. Only claims of
 * the edited file's project count (the same path in another repo is another
 * file); worktrees of that project are then told apart.
 */
import { z } from '../z';

import { looksLive } from '../agents/liveness';
import type { HubContext } from '../context';
import { decodeRows } from '../db/rows';
import { normalizeFsPath } from '../gitDirs';
import { EpochMs, Pid, RepoPath, type ClaimTarget, type ProjectId, type SessionId } from '../schemas';
import { targetsOverlap } from './overlap';
import { HeldClaim } from './queries';

export interface GateClaim {
  claim: HeldClaim;
  /** The holder registered in the worktree this edit is in. */
  sameWorktree: boolean;
}

/** What the verdict needs of a claim. */
export interface Gated {
  claim: Pick<HeldClaim, 'session_id' | 'target_kind'>;
  sameWorktree: boolean;
}

export type GateVerdict<C extends Gated = GateClaim> =
  | { kind: 'allow' }
  | { kind: 'note'; others: C[] }
  | { kind: 'deny'; blocking: C[] };

const GateRow = HeldClaim.extend({
  agent_pid: Pid,
  agent_heartbeat_at: EpochMs,
  agent_ended_at: EpochMs.nullable(),
  agent_worktree: z.string(),
});

const isPathClaim = (c: Gated) => c.claim.target_kind === 'file' || c.claim.target_kind === 'dir';

function folded(t: ClaimTarget): ClaimTarget {
  return t.kind === 'resource' ? t : { ...t, path: RepoPath.parse(t.path.toLowerCase()) };
}

export interface GateOptions {
  /** Compare paths case-insensitively. Default: on Windows. */
  foldCase?: boolean;
}

/** Where an edit is: the file's project, and the real path of its worktree (`GitDirs.worktree`), to tell same-worktree holders apart. */
export interface EditPlace {
  project: ProjectId;
  worktree: string;
}

/**
 * Unreleased, unexpired claims overlapping a file: other holders only if they
 * look live; your own (`me`) regardless of your heartbeat (a sleeping session
 * still owns what it claimed). The hub is read once, here; the answer can then be
 * asked about many files (a patch) at little cost.
 */
export function gateClaimsAt(ctx: HubContext, me: SessionId | null, where: EditPlace, opts: GateOptions = {}): (file: RepoPath) => GateClaim[] {
  const here = where.worktree;
  const foldCase = opts.foldCase ?? process.platform === 'win32';
  const now = ctx.now();
  const rows = decodeRows(
    GateRow,
    ctx
      .db()
      .prepare(
        `SELECT c.*, a.name AS agent_name, a.kind AS agent_kind, a.task AS agent_task, a.pid AS agent_pid,
                a.heartbeat_at AS agent_heartbeat_at, a.ended_at AS agent_ended_at, a.worktree AS agent_worktree
         FROM claims c JOIN agents a ON a.session_id = c.session_id
         WHERE c.released_at IS NULL AND c.expires_at > :now AND c.target_kind != 'resource'
           AND c.project = :project AND (a.ended_at IS NULL OR c.session_id = :me)
         ORDER BY c.created_at`,
      )
      .all({ now, me, project: where.project }),
    'claims',
  );
  const realWorktree = new Map<string, string>();
  const same = (w: string) => {
    let real = realWorktree.get(w);
    if (real === undefined) realWorktree.set(w, (real = normalizeFsPath(w)));
    return foldCase ? real.toLowerCase() === here.toLowerCase() : real === here;
  };
  const fold = (t: ClaimTarget) => (foldCase ? folded(t) : t);
  const held = rows
    .filter((r) => r.session_id === me || looksLive({ pid: r.agent_pid, heartbeat_at: r.agent_heartbeat_at, ended_at: r.agent_ended_at }, now, ctx.isPidAlive))
    .map((r) => ({ target: fold(r.target_key), claim: r }));
  return (file) => {
    const want = fold({ kind: 'file', path: file });
    return held.filter((h) => targetsOverlap(h.target, want)).map(({ claim }) => ({ claim, sameWorktree: same(claim.agent_worktree) }));
  };
}

/** `gateClaimsAt` for one file. */
export function gateClaims(ctx: HubContext, file: RepoPath, me: SessionId | null, where: EditPlace, opts: GateOptions = {}): GateClaim[] {
  return gateClaimsAt(ctx, me, where, opts)(file);
}

/** The decision from the overlapping claims. Pure. */
export function gateVerdict<C extends Gated>(claims: C[], me: SessionId | null): GateVerdict<C> {
  const others = claims.filter((c) => c.claim.session_id !== me);
  if (others.length === 0) return { kind: 'allow' };
  if (claims.some((c) => c.claim.session_id === me && isPathClaim(c))) return { kind: 'allow' };
  const blocking = others.filter((c) => c.sameWorktree && isPathClaim(c));
  return blocking.length > 0 ? { kind: 'deny', blocking } : { kind: 'note', others };
}
