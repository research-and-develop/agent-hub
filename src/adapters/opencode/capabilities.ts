/** What each OpenCode version can do. Every number here was seen on a real OpenCode (`scripts/probe-opencode/`), never guessed. */
import type { DeliveryLevel, HarnessVersion } from '../../core/schemas';
import { levelFor, type VerifiedLevel, type Version } from '../shared/version';

/** The first version with the plugin system the plugin is written for. 1.x has another one. */
export const PLUGIN_SINCE: Version = [2, 7, 0];

/** The delivery level of each verified version, lowest first. */
export const VERIFIED: readonly VerifiedLevel[] = [
  { level: 'turn-end', since: PLUGIN_SINCE, evidence: 'probe 2027-01-01: messages added in the step hook reach the model call, a note in the idle hook keeps the turn going' },
  { level: 'idle-wake', since: PLUGIN_SINCE, evidence: 'probe 2027-01-01: `session.synthetic` starts a turn in an idle session' },
];

export const openCodeCapability = (version: HarnessVersion | null): DeliveryLevel => levelFor(version, VERIFIED);
