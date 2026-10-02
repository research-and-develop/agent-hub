/**
 * When do two targets collide? Pure, and the single definition every claim
 * check, who_owns and staleness check uses.
 *
 *   dir    covers every file, symbol and sub-dir under it (and vice versa)
 *   file   covers all its symbols
 *   symbol overlaps the same symbol and its members (`A` ~ `A.b`), never a
 *          sibling (`a` vs `b` in one file is the "two agents, one file" case)
 *   resource overlaps the same kind with the same name or a "/"-nested one
 *          (`res:db/public` ~ `res:db/public/agents`); never a path
 *
 * Paths compare exactly (case-sensitive, like git).
 */
import type { ClaimTarget } from '../schemas';

const under = (path: string, dir: string) => path === dir || path.startsWith(`${dir}/`);
const nested = (a: string, b: string, sep: string) => a === b || a.startsWith(b + sep) || b.startsWith(a + sep);

export function targetsOverlap(a: ClaimTarget, b: ClaimTarget): boolean {
  if (a.kind === 'resource' || b.kind === 'resource') {
    return a.kind === 'resource' && b.kind === 'resource' && a.resource === b.resource && nested(a.name, b.name, '/');
  }
  if (a.kind === 'dir' && b.kind === 'dir') return nested(a.path, b.path, '/');
  if (a.kind === 'dir') return under(b.path, a.path);
  if (b.kind === 'dir') return under(a.path, b.path);
  if (a.path !== b.path) return false;
  if (a.kind === 'symbol' && b.kind === 'symbol') return nested(a.symbol, b.symbol, '.');
  return true;
}

/** The path a non-resource target is about (for git questions), else null. */
export const targetPath = (t: ClaimTarget): string | null => (t.kind === 'resource' ? null : t.path);
