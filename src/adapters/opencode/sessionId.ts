/**
 * OpenCode's session ids are `ses_…`, and the hub's must be UUIDs. So a session's hub
 * id is made from its root session's: the same one each time, so a session that is
 * resumed finds its own row. The plugin computes it and names it on every call.
 */
import { createHash } from 'node:crypto';

import { SessionId } from '../../core/schemas';
import { z } from '../../core/z';

export const OpenCodeSessionId = z.string().regex(/^ses\S+$/, 'must be an OpenCode session id (ses_…)').brand<'OpenCodeSessionId'>();
export type OpenCodeSessionId = z.output<typeof OpenCodeSessionId>;

/**
 * A UUID of version 8 (RFC 9562: made by a rule of our own) from the SHA-256 of
 * `opencode:<root session id>`. Never change the rule: every session would become a new agent.
 */
export function hubSessionId(root: OpenCodeSessionId): SessionId {
  const hex = createHash('sha256').update(`opencode:${root}`).digest('hex');
  const variant = ((parseInt(hex.charAt(16), 16) & 0x3) | 0x8).toString(16);
  return SessionId.parse(`${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`);
}
