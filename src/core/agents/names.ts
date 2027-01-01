/**
 * Which hub name a session gets, and who chose it.
 *
 * A name the user chose leads: the session's name in its harness (`title.ts`
 * follows it) or AGENT_HUB_NAME. `hub_register` then changes only the task.
 * Otherwise the agent picks one, or the hub gives a default one
 * (`defaultName.ts`).
 */
import type { DatabaseSync } from 'node:sqlite';

import type { SessionHarness } from '../context';
import type { AgentRow } from '../db/rows';
import { HubError } from '../errors';
import { formatAge } from '../format';
import { nameSlug } from '../project';
import { AgentName, type EpochMs, type NameSource, type SessionId, type SessionTitle } from '../schemas';
import { NAME_MAX, chooseDefaultName } from './defaultName';
import { findLiveByName } from './queries';
import { givenTask } from './task';

/**
 * The hub name for a session's name in its harness: that name when it is a
 * valid one, else its slug ("Fix the login bug!" → `fix-the-login-bug`).
 * Null when no letter a-z is left of it: a bare `5` says nothing.
 */
export function nameFromTitle(title: SessionTitle): AgentName | null {
  const same = AgentName.safeParse(title);
  if (same.success) return same.data;
  const slug = nameSlug(title, NAME_MAX);
  return /[a-z]/.test(slug) ? AgentName.parse(slug) : null;
}

/** `base`, or `base-2`, `base-3`… while another live session has it. */
export function freeName(db: DatabaseSync, base: AgentName, self: SessionId | null): AgentName {
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '' : `-${n}`;
    const name = n === 1 ? base : AgentName.parse(base.slice(0, NAME_MAX - suffix.length).replace(/[-_]+$/, '') + suffix);
    const holder = findLiveByName(db, name);
    if (!holder || holder.session_id === self) return name;
  }
}

/** A session's name with where it comes from: the columns that are written together. */
export interface Naming {
  name: AgentName;
  /** `name_auto`: the hub chose it. */
  auto: boolean;
  from: NameSource | null;
  title: SessionTitle | null;
  titleSet: SessionTitle | null;
}

/** The name a registration asks for. */
export type NameRequest =
  /** `hub_register`: `agent`; AGENT_HUB_NAME: `env`. */
  | { kind: 'agent' | 'env'; name: AgentName }
  /** A new session without a name. */
  | { kind: 'default' }
  /** The session's own, when it revives or another process of its thread takes it over. `ifTaken`: when a live agent has it by now. */
  | { kind: 'own'; ifTaken: 'refuse' | 'default' };

export interface ResolveContext {
  now: EpochMs;
  /** The folder a default name is made from (`defaultNameStem`). */
  stem: string;
  harness: Pick<SessionHarness, 'kind' | 'pid'> | null;
}

function nameTaken(holder: AgentRow, now: number): HubError {
  const task = givenTask(holder.task);
  return new HubError(
    'CONFLICT',
    `The name "${holder.name}" belongs to a live ${holder.kind} session (${task === null ? '' : `task: "${task}", `}seen ${formatAge(now - holder.heartbeat_at)} ago). Pick another name.`,
    { holder: holder.session_id },
  );
}

/**
 * Inside register's transaction: the name for `mine` (its row, null when it is
 * new). `kept`: the user chose the session's name, so the one asked for was
 * not taken. Throws CONFLICT when a live agent has the name and only another
 * choice helps.
 */
export function resolveName(db: DatabaseSync, req: NameRequest, mine: AgentRow | null, c: ResolveContext): Naming & { kept: boolean } {
  const self = mine?.session_id ?? null;
  const heldBy = (name: AgentName) => {
    const holder = findLiveByName(db, name);
    return holder && holder.session_id !== self ? holder : null;
  };
  const byDefault = (): Naming => ({ name: chooseDefaultName(db, { ...c, self }), auto: true, from: null, title: null, titleSet: null });
  const own: Naming | null = mine && { name: mine.name, auto: mine.name_auto === true, from: mine.name_from, title: mine.title, titleSet: mine.title_set };

  /** The name it has; when a live agent took that while this session was ended, the next best one, or null. */
  const ownOrNext = (o: Naming): Naming | null => {
    if (!heldBy(o.name)) return o;
    const base = o.from === 'harness' && o.title !== null ? nameFromTitle(o.title) : null;
    if (base) return { ...o, name: freeName(db, base, self) };
    return o.auto ? byDefault() : null;
  };

  if (req.kind === 'default') return { ...byDefault(), kept: false };
  if (req.kind === 'own') {
    const next = own && ownOrNext(own);
    if (next) return { ...next, kept: false };
    const holder = own && heldBy(own.name);
    if (holder && req.ifTaken === 'refuse') throw nameTaken(holder, c.now);
    return { ...byDefault(), kept: false };
  }
  if (req.kind === 'agent' && own) {
    // Its own default name given back is no choice: it stays a default name, and only the task changes.
    if (own.auto && own.name === req.name && !heldBy(own.name)) return { ...own, kept: false };
    const users = own.from === 'harness' || own.from === 'env' ? ownOrNext(own) : null;
    if (users) return { ...users, kept: users.name !== req.name };
  }
  const holder = heldBy(req.name);
  if (holder) throw nameTaken(holder, c.now);
  return { name: req.name, auto: false, from: req.kind, title: own?.title ?? null, titleSet: own?.titleSet ?? null, kept: false };
}
