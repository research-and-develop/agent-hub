/**
 * What the hook calls of a thread tell its idle waker, which wakes the thread
 * for a question once its turn has ended. The waker itself is still to come
 * (plan 2026-12-23, H3); until then nobody listens.
 */
import type { PromptId } from '../../core/schemas';

export interface CodexWaker {
  /** The thread called: it isn't idle. */
  busy(): void;
  /** Our Stop hook let this turn end. Another hook may still hold it: then more calls follow. */
  turnEnded(turn: PromptId, stopHookActive: boolean): void;
}

export const NO_WAKER: CodexWaker = { busy() {}, turnEnded() {} };
