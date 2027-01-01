/** `edit`: the edit gate. Lets everything through yet (P4). */
import type { AnswerTo } from '../wire';
import type { HookEventCall } from './index';

export function edit(_call: HookEventCall<'edit'>): AnswerTo<'edit'> | null {
  return null;
}
