/** `step`: messages that arrived since the last one, shown once (`shared/digest.ts`). The orientation follows with the plugin's step hook (P3). */
import { plural } from '../../../core/format';
import { commitDigest, digestText, planDigest } from '../../shared/digest';
import type { AnswerTo } from '../wire';
import type { HookEventCall } from './index';

export function step({ hub, me, late }: HookEventCall<'step'>): AnswerTo<'step'> | null {
  if (!me) return null;
  const plan = planDigest(hub, me.session_id);
  if (!plan || late() || !commitDigest(hub, me.session_id, plan)) return null;
  return { notes: [{ text: digestText(plan.messages), description: `agent-hub: ${plural(plan.messages.length, 'message')}` }] };
}
