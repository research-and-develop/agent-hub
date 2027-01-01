/** `idle`: the turn-end hold. Holds nothing yet (P3). */
import type { AnswerTo } from '../wire';
import type { HookEventCall } from './index';

export function idle(_call: HookEventCall<'idle'>): AnswerTo<'idle'> | null {
  return null;
}
