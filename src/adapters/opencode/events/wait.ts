/** `wait`: pending until the plugin cancels it. Wakes for nothing yet (P6). */
import type { HubContext } from '../../../core/context';
import type { SessionId } from '../../../core/schemas';
import type { AnswerTo, CallOf } from '../wire';

export interface WaitCall {
  call: CallOf<'wait'>;
  /** The server's own context: a wait outlives a hook's. */
  ctx: HubContext;
  session: SessionId;
  /** Aborted when the plugin cancels. Nothing else ends a wait. */
  signal: AbortSignal;
}

export function wait({ signal }: WaitCall): Promise<AnswerTo<'wait'> | null> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(null);
    signal.addEventListener('abort', () => resolve(null), { once: true });
  });
}
