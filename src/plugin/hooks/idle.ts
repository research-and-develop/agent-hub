/** The turn is about to end. Holds nothing yet (P3). */
import type { Hub } from '../hub';
import type { SessionHooks } from '../opencode';

export async function onIdle(_hub: Hub, _event: SessionHooks['experimental.idle']): Promise<void> {}
