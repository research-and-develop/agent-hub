/**
 * ClaimTarget: WHAT a claim or a message is about.
 *
 *   file      src/lib/x.ts                  one file
 *   dir       src/lib/comms/                everything under a directory
 *   symbol    src/lib/x.ts#buildSplitOrigin one function/class/member in a file
 *   resource  res:db/sales_estimate_items   anything shared that is not a file
 *
 * Agents type the STRING form (tool args, CLI); the hub works on the OBJECT
 * form; SQLite stores the canonical string (`claims.target_key`). The codec
 * `ClaimTargetString` converts both ways, and `encode(decode(s))` is the
 * canonical key — so `.\src\lib\x.ts` and `src/lib/x.ts` claim the same thing.
 *
 * The `res:` prefix is unambiguous because ":" can never appear in a
 * RepoPath (Windows forbids it), so no file path can start with "res:".
 */
import { z } from 'zod';

import { RepoPath } from './repoPath';

/** `name` or `Outer.inner` — identifiers survive edits where line numbers don't. */
export const SymbolName = z
  .string()
  .trim()
  .max(200, 'must be at most 200 characters')
  .regex(
    /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/,
    'must be an identifier or a dotted member path (e.g. "buildSplitOrigin" or "HubError.constructor")',
  )
  .brand<'SymbolName'>();
export type SymbolName = z.output<typeof SymbolName>;

/** Kinds of shared non-file things agents collide on. */
export const ResourceKind = z.enum(['db', 'port', 'process', 'migration', 'external', 'other']);
export type ResourceKind = z.output<typeof ResourceKind>;

export const ResourceName = z
  .string()
  .trim()
  .max(128, 'must be at most 128 characters')
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/, 'must start with a letter or digit and use only letters, digits and . _ : / -')
  .brand<'ResourceName'>();
export type ResourceName = z.output<typeof ResourceName>;

const FileTarget = z.object({ kind: z.literal('file'), path: RepoPath });
const DirTarget = z.object({ kind: z.literal('dir'), path: RepoPath });
const SymbolTarget = z.object({ kind: z.literal('symbol'), path: RepoPath, symbol: SymbolName });
const ResourceTarget = z
  .object({ kind: z.literal('resource'), resource: ResourceKind, name: ResourceName })
  .superRefine((t, ctx) => {
    if (t.resource !== 'port') return;
    const port = Number(t.name);
    if (!/^\d+$/.test(t.name) || port < 1 || port > 65535) {
      ctx.addIssue({ code: 'custom', path: ['name'], message: 'a port resource must be a number from 1 to 65535 (e.g. "res:port/3543")' });
    }
  });

export const ClaimTarget = z.discriminatedUnion('kind', [FileTarget, DirTarget, SymbolTarget, ResourceTarget]);
export type ClaimTarget = z.output<typeof ClaimTarget>;
export type ClaimTargetKind = ClaimTarget['kind'];

const RESOURCE_PREFIX = 'res:';

/** String → unvalidated object form. ClaimTarget validates/normalises it. */
export function splitTargetString(raw: string): z.input<typeof ClaimTarget> | string {
  const s = raw.trim();
  if (s.startsWith(RESOURCE_PREFIX)) {
    const rest = s.slice(RESOURCE_PREFIX.length);
    const slash = rest.indexOf('/');
    if (slash <= 0 || slash === rest.length - 1) {
      return 'a resource target looks like "res:<kind>/<name>", e.g. "res:db/sales_estimate_import_items" or "res:port/3543"';
    }
    return { kind: 'resource', resource: rest.slice(0, slash) as ResourceKind, name: rest.slice(slash + 1) };
  }
  const hash = s.lastIndexOf('#');
  if (hash >= 0) return { kind: 'symbol', path: s.slice(0, hash), symbol: s.slice(hash + 1) };
  if (/[/\\]$/.test(s)) return { kind: 'dir', path: s };
  return { kind: 'file', path: s };
}

/**
 * Object → canonical string. Inverse of splitTargetString on valid targets.
 * Takes the unbranded input form because a codec encodes AFTER running its
 * output schema backwards; a branded ClaimTarget is assignable to it.
 */
export function formatTarget(t: z.input<typeof ClaimTarget>): string {
  switch (t.kind) {
    case 'file':
      return t.path;
    case 'dir':
      return `${t.path}/`;
    case 'symbol':
      return `${t.path}#${t.symbol}`;
    case 'resource':
      return `${RESOURCE_PREFIX}${t.resource}/${t.name}`;
  }
}

export const ClaimTargetString = z
  .codec(z.string().max(1400, 'is too long'), ClaimTarget, {
    decode: (raw, ctx) => {
      const split = splitTargetString(raw);
      if (typeof split === 'string') {
        ctx.issues.push({ code: 'custom', message: split, input: raw });
        return z.NEVER;
      }
      return split;
    },
    encode: formatTarget,
  })
  .meta({
    description:
      'What this is about: a file "src/a.ts", a directory "src/lib/", a symbol "src/a.ts#fnName", or a shared resource "res:<db|port|process|migration|external|other>/<name>".',
    examples: ['src/lib/db/queries/sales_estimates/listForApiFeed.ts', 'src/lib/comms/', 'src/a.ts#buildSplitOrigin', 'res:db/sales_estimate_import_items'],
  });

/** The canonical storage/equality key for a target. */
export const targetKey = (t: ClaimTarget): string => formatTarget(t);
