/**
 * Opaque identifiers. Each is a lowercase UUID with its OWN brand, so a
 * MessageId can never be passed where a ClaimId is expected — tsc rejects it,
 * even though both are strings at runtime.
 */
import { randomUUID } from 'node:crypto';

import { z } from '../z';

/** RFC 9562: versions 1 to 8, plus the nil and max UUIDs. */
const UUID_RE =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|0{8}-0{4}-0{4}-0{4}-0{12}|f{8}-f{4}-f{4}-f{4}-f{12})$/;

/** Accepts any-case UUIDs with surrounding whitespace; stores lowercase. */
const uuid = () => z.string().trim().toLowerCase().refine((s) => UUID_RE.test(s), 'must be a UUID');

export const SessionId = uuid().brand<'SessionId'>();
export type SessionId = z.output<typeof SessionId>;

export const MessageId = uuid().brand<'MessageId'>();
export type MessageId = z.output<typeof MessageId>;

export const ThreadId = uuid().brand<'ThreadId'>();
export type ThreadId = z.output<typeof ThreadId>;

export const ClaimId = uuid().brand<'ClaimId'>();
export type ClaimId = z.output<typeof ClaimId>;

/**
 * A message's position: its SQLite rowid, which only grows (the hub never
 * deletes messages, and VACUUM is guarded against). 0 means "before every
 * message", which is what a never-set (NULL) cursor reads as.
 */
export const MessageSeq = z.int('must be an integer message position').nonnegative('must be 0 or more').brand<'MessageSeq'>();
export type MessageSeq = z.output<typeof MessageSeq>;

// Minting goes through the schema too: no `as` casts to a brand anywhere.
export const newSessionId = (): SessionId => SessionId.parse(randomUUID());
export const newMessageId = (): MessageId => MessageId.parse(randomUUID());
export const newThreadId = (): ThreadId => ThreadId.parse(randomUUID());
export const newClaimId = (): ClaimId => ClaimId.parse(randomUUID());
