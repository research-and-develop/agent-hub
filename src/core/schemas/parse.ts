/**
 * Boundary helpers: the only way a schema failure becomes an error.
 *
 * Every value crossing a boundary — MCP tool args, CLI argv, hook payloads
 * from an agent harness, SQLite rows — goes through `parseOrThrow` (or the
 * MCP SDK's own parse of a tool's inputSchema). The thrown HubError carries a
 * readable multi-line message (agents act on text, not on issue arrays) plus
 * the flattened issues in `details` for programmatic use.
 */
import { z } from 'zod';

import { HubError } from '../errors';

export interface IssueSummary {
  path: string;
  message: string;
}

export function summarizeIssues(error: z.ZodError): IssueSummary[] {
  return error.issues.map((issue) => ({
    path: issue.path.length ? issue.path.map(String).join('.') : '(root)',
    message: issue.message,
  }));
}

/** Parse (= decode, for codecs) or throw INVALID_INPUT naming `what` was wrong. */
export function parseOrThrow<S extends z.ZodType>(schema: S, value: unknown, what: string): z.output<S> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new HubError('INVALID_INPUT', `Invalid ${what}:\n${z.prettifyError(result.error)}`, {
    issues: summarizeIssues(result.error),
  });
}

/**
 * Encode a codec's output back to its wire/storage form, or throw.
 * A failure here means our own value was malformed, so it is INTERNAL — never
 * blame the caller for a value we built.
 */
export function encodeOrThrow<S extends z.ZodType>(schema: S, value: z.output<S>, what: string): z.input<S> {
  const result = schema.safeEncode(value);
  if (result.success) return result.data;
  throw new HubError('INTERNAL', `Could not encode ${what}:\n${z.prettifyError(result.error)}`, {
    issues: summarizeIssues(result.error),
  });
}
