/** One handler per event that is answered from the hub's state. `open`, `wait` and `unwake` need the server itself: `../dispatch.ts`. */
import type { HubContext } from '../../../core/context';
import type { AgentRow } from '../../../core/db/rows';
import type { CallOf, HookAnswer } from '../wire';
import { edit } from './edit';
import { idle } from './idle';
import { step } from './step';

export type QuickEvent = 'step' | 'idle' | 'edit';

export interface HookEventCall<E extends QuickEvent = QuickEvent> {
  call: CallOf<E>;
  /** The hook's own context: short waits, no git process. */
  hub: HubContext;
  /** This session's row; null when it has not joined. */
  me: AgentRow | null;
  /** The plugin may have stopped waiting: from now on no message may count as shown. */
  late(): boolean;
}

export function handleOpenCodeEvent(c: HookEventCall): HookAnswer | null {
  switch (c.call.event) {
    case 'step':
      return step({ ...c, call: c.call });
    case 'idle':
      return idle({ ...c, call: c.call });
    case 'edit':
      return edit({ ...c, call: c.call });
  }
}
