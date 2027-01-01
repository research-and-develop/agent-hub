/** Before each model call. Keeps track of the turn; the orientation and the digest follow (P3). */
import { randomUUID } from 'node:crypto';

import { PromptId } from '../../core/schemas';
import { working, type Hub } from '../hub';
import type { SessionHooks } from '../opencode';

export async function onStep(hub: Hub, { sessionID, first }: SessionHooks['experimental.step']): Promise<void> {
  const at = await working(hub, sessionID);
  if (at?.isRoot) hub.registry.apply(at.record, { type: 'step', first, turn: PromptId.parse(randomUUID()) });
}
