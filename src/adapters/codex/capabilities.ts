/** What each Codex version can do. Every number here was seen on a real Codex (`scripts/probe-codex/`), never guessed. */
import type { DeliveryLevel, HarnessVersion } from '../../core/schemas';
import { atLeast, levelFor, parseVersion, type VerifiedLevel, type Version } from '../shared/version';

/**
 * From here on every tool call names its thread and the thread's root session
 * (`_meta.threadId`, `_meta.sessionId`), and hooks can call a tool the model
 * doesn't see. An older or unreadable version is treated like any other client.
 */
export const CALLERS_SINCE: Version = [0, 179, 0];

export function namesItsCallers(version: string | undefined): boolean {
  const v = version === undefined ? null : parseVersion(version);
  return v !== null && atLeast(v, CALLERS_SINCE);
}

/** The delivery level of each verified version, lowest first. */
export const VERIFIED: readonly VerifiedLevel[] = [
  { level: 'turn-end', since: CALLERS_SINCE, evidence: 'probe 2026-12-23, 2026-12-24: context from SessionStart, UserPromptSubmit and PostToolUse reaches the model, a held Stop goes on' },
  { level: 'idle-wake', since: CALLERS_SINCE, evidence: 'probe 2026-12-23 (0.179.0), 2026-12-29 (0.180.0): `codex queue` starts a turn in an idle thread' },
];

export const codexCapability = (version: HarnessVersion | null): DeliveryLevel => levelFor(version, VERIFIED);
