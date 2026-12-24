/**
 * The turn-end hold (Stop): once per set of questions still waiting on the
 * agent, the same rules as for Claude Code (`shared/hold.ts`). A turn that
 * already goes on because of a Stop hook is never held, so a hold can't loop.
 */
import { commitHold, holdText, planHold } from '../../shared/hold';
import { blockStop, type HookOutput } from '../output';
import type { StopPayload } from '../payloads';
import type { CodexHookCall } from './index';

export function stop({ payload, hub, me, late }: CodexHookCall<StopPayload>): HookOutput | null {
  if (!me || payload.stop_hook_active === true) return null;
  const plan = planHold(hub, me.session_id);
  if (!plan || late() || !commitHold(hub, me.session_id, plan, payload.turn_id)) return null;
  return blockStop(holdText(plan.questions));
}
