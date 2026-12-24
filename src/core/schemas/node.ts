/** The Node that runs an agent's hooks and MCP server (`hub install --node`). */
import path from 'node:path';

import { z } from '../z';

import { oneLine } from './text';

/**
 * What an install records: `node`, looked up on PATH at every start, or an
 * absolute path, kept as given (a link stays a link). A relative path would be
 * another file in every folder an agent starts in.
 */
export const NodeCommand = oneLine(32_767)
  .refine(
    (s) => s === 'node' || path.win32.isAbsolute(s) || path.posix.isAbsolute(s),
    'must be "node" (looked up on PATH at every start) or the full path of a Node executable (e.g. "C:\\\\Program Files\\\\nodejs\\\\node.exe")',
  )
  .brand<'NodeCommand'>();
export type NodeCommand = z.output<typeof NodeCommand>;

/** A Node's own version, as `process.versions.node` gives it: `24.18.0`, `25.0.0-nightly2026…`. */
export const NodeVersion = oneLine(64)
  .regex(/^\d+\.\d+\.\d+/, 'must be a Node version (e.g. "24.18.0")')
  .brand<'NodeVersion'>();
export type NodeVersion = z.output<typeof NodeVersion>;
