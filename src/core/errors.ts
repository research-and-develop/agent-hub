/**
 * The one error type every layer throws on purpose.
 *
 * `code` is a stable machine-readable string (agents and adapters branch on
 * it); `message` is the human/agent-readable explanation and must stand on its
 * own, because an MCP client usually shows nothing else. `details` carries
 * structured context (schema issues, the conflicting claim, …).
 *
 * Anything that is NOT a HubError reaching a boundary is a bug, and the
 * boundary reports it as `INTERNAL` without echoing its raw text.
 */
export type HubErrorCode =
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'NOT_REGISTERED'
  | 'CONFLICT'
  | 'EXPIRED'
  | 'NOT_A_GIT_REPO'
  | 'SCHEMA_TOO_NEW'
  | 'HUB_UNAVAILABLE'
  /** A program the hub runs for the user (`claude mcp add`) failed; the message carries its output. */
  | 'EXTERNAL_FAILED'
  | 'INTERNAL';

export class HubError<T = unknown> extends Error {
  readonly code: HubErrorCode;
  readonly details: T | null;

  constructor(code: HubErrorCode, message: string, details: T | null = null) {
    super(message);
    Object.setPrototypeOf(this, HubError.prototype);
    this.name = 'HubError';
    this.code = code;
    this.details = details;
  }
}

export function isHubError(e: unknown): e is HubError {
  return e instanceof HubError;
}
