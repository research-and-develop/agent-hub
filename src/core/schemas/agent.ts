/** Who is talking: agent names, harness kinds, delivery capabilities. */
import { z } from '../z';

import { oneLine } from './text';

/**
 * The address other agents use (`public-api`, `receivable-fix`). Matches the
 * session names people already give Claude Code sessions: lowercase letters,
 * digits, `-` and `_`. Input is trimmed and lowercased, never otherwise
 * rewritten — a silently "fixed" name would be an address nobody typed.
 */
export const AgentName = z
  .string()
  .trim()
  .toLowerCase()
  .min(1, 'must not be empty')
  .max(48, 'must be at most 48 characters')
  .regex(
    /^[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?$/,
    'must be lowercase letters, digits, "-" or "_", starting and ending with a letter or digit (e.g. "public-api")',
  )
  .brand<'AgentName'>();
export type AgentName = z.output<typeof AgentName>;

/**
 * A session's name in its harness, as the user sees it there (Claude Code:
 * `--name`, `/rename`; `session_title` in its payloads). Any script, kept to
 * one line of at most 200 characters (Claude Code's own limit). The hub name
 * made from it is `nameFromTitle` (`core/agents/names.ts`).
 */
export const SessionTitle = z
  .string()
  .overwrite((s) => [...s.replace(/[\s\u0000-\u001F\u007F]+/g, ' ').trim()].slice(0, 200).join('').trimEnd())
  .min(1, 'must not be empty')
  .brand<'SessionTitle'>();
export type SessionTitle = z.output<typeof SessionTitle>;

/**
 * Who chose a session's hub name, when the hub itself didn't: its agent
 * (`hub_register`), AGENT_HUB_NAME, or the session's name in its harness.
 */
export const NameSource = z.enum(['agent', 'env', 'harness']);
export type NameSource = z.output<typeof NameSource>;

/** The harness an agent runs in. Decides which adapter delivers its messages. */
export const AgentKind = z.enum(['claude-code', 'codex', 'opencode', 'gemini', 'hermes', 'other']);
export type AgentKind = z.output<typeof AgentKind>;

/**
 * A harness the hub can link a session to (`agents.harness`): every kind but
 * `other`, which names no process to find.
 */
export const HarnessKind = AgentKind.exclude(['other']);
export type HarnessKind = z.output<typeof HarnessKind>;

/**
 * The harness's own version string as its MCP client reports it
 * (`clientInfo.version`, e.g. `2.1.352`). Stored as given; adapters compare
 * it against the versions they verified, and anything they can't read counts
 * as unverified.
 */
export const HarnessVersion = oneLine(64).brand<'HarnessVersion'>();
export type HarnessVersion = z.output<typeof HarnessVersion>;

/**
 * A build of the hub's MCP server: the first 12 hex digits of its file's
 * SHA-256 (`core/build.ts`). Compared for equality only; it says "another
 * build", never which one is newer.
 */
export const ServerBuild = z
  .string()
  .regex(/^[0-9a-f]{12}$/, 'must be 12 lowercase hex digits')
  .brand<'ServerBuild'>();
export type ServerBuild = z.output<typeof ServerBuild>;

/**
 * The harness's id for one turn (Claude Code's `prompt_id`): every hook
 * payload of a turn carries the same one, a new turn a new one (fixtures
 * 2.1.352). Opaque; stored in `agents.turn_id` and `stop_held_turn` so the
 * doorbell can tell whether its turn is still the latest.
 */
export const PromptId = oneLine(128).brand<'PromptId'>();
export type PromptId = z.output<typeof PromptId>;

/**
 * How far the hub can push a message into an agent, weakest first. An adapter
 * declares the highest level its agent version supports; everything below it
 * is implied, and anything unverified falls back to `pull`.
 */
export const DELIVERY_LEVELS = ['pull', 'in-turn', 'turn-end', 'idle-wake'] as const;
export const DeliveryLevel = z.enum(DELIVERY_LEVELS);
export type DeliveryLevel = z.output<typeof DeliveryLevel>;

export function supportsDelivery(declared: DeliveryLevel, wanted: DeliveryLevel): boolean {
  return DELIVERY_LEVELS.indexOf(declared) >= DELIVERY_LEVELS.indexOf(wanted);
}

/** The weaker of two levels. */
export function minDelivery(a: DeliveryLevel, b: DeliveryLevel): DeliveryLevel {
  return supportsDelivery(a, b) ? b : a;
}

/**
 * An OS process id. Liveness never trusts it alone — Windows reuses pids —
 * so it is always paired with a recent heartbeat.
 */
export const Pid = z.int('must be an integer process id').positive('must be positive').brand<'Pid'>();
export type Pid = z.output<typeof Pid>;

/**
 * Where `hub install <agent>` writes its config, in the harness's own terms:
 * `local` (this checkout, not committed), `project` (committed with the repo)
 * or `user` (every project of this OS user).
 */
export const InstallScope = z.enum(
  ['local', 'project', 'user'],
  'must be "user" (all your projects, the default), "local" (this checkout) or "project" (committed)',
);
export type InstallScope = z.output<typeof InstallScope>;
export const DEFAULT_INSTALL_SCOPE: InstallScope = 'user';
