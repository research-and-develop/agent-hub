/**
 * Staleness: a message is re-checked when it is DELIVERED, not trusted as of
 * when it was sent. Pure — the facts are gathered by the caller (views.ts).
 *
 * Precedence, most decisive first:
 *   resolved      closed (answered / withdrawn / superseded) — record only
 *   expired       a question whose wait ran out — the sender moved on
 *   sender-gone   the sender's session ended — nobody is waiting
 *   obsolete      the claim it was about has been released
 *   changed-since commits touched its target after it was sent
 *   live          none of the above
 */
import { plural } from '../format';
import type { CloseReason, DeliveryState, MessageKind } from '../schemas';

export interface StalenessFacts {
  kind: MessageKind;
  closedReason: CloseReason | null;
  waitUntil: number | null;
  now: number;
  senderEnded: boolean;
  /** null: the message was not about a claim. */
  aboutClaimReleased: boolean | null;
  /** null: unknown (no target path, no sender HEAD, or git could not say). */
  commitsSince: number | null;
  targetPath: string | null;
}

export interface Staleness {
  state: DeliveryState;
  note: string | null;
}

export function deliveryState(f: StalenessFacts): Staleness {
  if (f.closedReason) return { state: 'resolved', note: `closed: ${f.closedReason}` };
  if (f.kind === 'question' && f.waitUntil !== null && f.waitUntil <= f.now) {
    return { state: 'expired', note: 'the sender stopped waiting — answer only if it is still useful' };
  }
  if (f.senderEnded) return { state: 'sender-gone', note: "the sender's session has ended — nobody is waiting for an answer" };
  if (f.aboutClaimReleased) return { state: 'obsolete', note: 'the claim it was about has since been released' };
  if (f.commitsSince !== null && f.commitsSince > 0) {
    return { state: 'changed-since', note: `since it was sent, ${plural(f.commitsSince, 'commit')} touched ${f.targetPath ?? 'its target'}` };
  }
  return { state: 'live', note: null };
}
