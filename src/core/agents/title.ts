/**
 * A session's hub name and its name in its harness (its title) stay the same
 * one. An adapter calls `syncTitle` when a payload says what the title is now
 * (Claude Code: at a session start and at every prompt).
 *
 * Who chose the hub name (`agents.name_from`) says which side follows:
 * - the user, in the harness: the hub name is made from the title, and goes
 *   back to a default one when the title goes away;
 * - the agent, while the user had not named the session: the harness is asked
 *   to show the agent's name (`show`), never in place of one the user set;
 * - AGENT_HUB_NAME: neither. A default name is never shown.
 *
 * The harness can drop what a hook asks for (an interrupted or blocked
 * prompt), so the title seen last (`agents.title`) and the one last asked for
 * (`title_set`) are kept apart. A title that is neither is the user's.
 */
import type { HubContext } from '../context';
import type { AgentRow } from '../db/rows';
import { withImmediateTx } from '../db/tx';
import type { AgentName, SessionTitle } from '../schemas';
import { chooseDefaultName, defaultNameStem } from './defaultName';
import { passName } from './formerNames';
import { inheritQuestions } from './inherit';
import { endSession } from './liveness';
import { freeName, nameFromTitle, type Naming } from './names';
import { findLiveByName, getAgent } from './queries';

export type TitleStep =
  | { do: 'nothing' }
  /** The user named the session: take that name. */
  | { do: 'follow'; base: AgentName }
  /** It had a name there and has none any more: back to a default one. */
  | { do: 'drop' }
  /** Ask the harness to show the name the agent picked. */
  | { do: 'show' }
  /** It shows that name now: whatever comes next is the user's. */
  | { do: 'seen' };

const NOTHING: TitleStep = { do: 'nothing' };

/** What to do for a session whose title is `title` now (null: none). `canShow`: the harness takes a title at this moment. */
export function titleStep(own: Pick<AgentRow, 'name' | 'name_from' | 'title' | 'title_set'>, title: SessionTitle | null, canShow: boolean): TitleStep {
  if (own.name_from === 'env') return NOTHING;
  const byAgent = own.name_from === 'agent';
  const base = title === null ? null : nameFromTitle(title);
  if (base === null) {
    // A title the hub can make no name from is still the user's: never shown over.
    if (byAgent && title !== null) return NOTHING;
    if (byAgent && canShow) return { do: 'show' };
    return own.title === null ? NOTHING : { do: 'drop' };
  }
  const agents = byAgent && (title === own.title || title === own.title_set);
  if (!agents) return title === own.title ? NOTHING : { do: 'follow', base };
  if (base !== own.name) return canShow ? { do: 'show' } : NOTHING;
  return title === own.title && title === own.title_set ? NOTHING : { do: 'seen' };
}

export interface TitleNews {
  /** The hub name changed. `base`: the name made from the title (`to` differs when another live session has it), null for a default one. */
  renamed: { from: AgentName; to: AgentName; base: AgentName | null } | null;
  /** The name the harness should show from now on. */
  show: AgentName | null;
}

export const NO_NEWS: TitleNews = { renamed: null, show: null };

/**
 * A closed window can still count as live here, because hooks don't sweep. If
 * the server process of whoever has `name` is gone, end that session as a
 * sweep would, so it doesn't cost this one its name.
 */
function endGoneHolder(ctx: HubContext, name: AgentName): void {
  const holder = findLiveByName(ctx.db(), name);
  if (holder && !ctx.isPidAlive(holder.pid)) endSession(ctx.db(), holder.session_id, ctx.now());
}

/** Inside the transaction: write the new name with what belongs to it. */
function rename(ctx: HubContext, row: AgentRow, to: Naming, base: AgentName | null): TitleNews {
  const db = ctx.db();
  const id = row.session_id;
  db.prepare(
    'UPDATE agents SET name = :name, name_auto = :auto, name_from = :from, title = :title, title_set = :titleSet WHERE session_id = :id',
  ).run({ ...to, auto: to.auto ? 1 : 0, id });
  passName(db, id, to.name, row.name);
  inheritQuestions(ctx, { id, name: to.name, project: row.project, explicit: !to.auto });
  return to.name === row.name ? NO_NEWS : { renamed: { from: row.name, to: to.name, base }, show: null };
}

/**
 * Bring `agent` (its row, as just read) in line with its title. Nothing to do,
 * the usual case, costs no query and no lock; else one transaction, on the row
 * as it is then. An ended session is left alone: the next prompt after its
 * revive does it. Never call it inside `withImmediateTx`.
 */
export function syncTitle(ctx: HubContext, agent: AgentRow, title: SessionTitle | null, canShow: boolean): TitleNews {
  if (titleStep(agent, title, canShow).do === 'nothing') return NO_NEWS;
  const db = ctx.db();
  // Reads the filesystem: before the write lock. The worktree stands for the folder of a session outside a repo.
  const stem = defaultNameStem(agent.project, agent.worktree);
  return withImmediateTx(db, () => {
    const row = getAgent(db, agent.session_id);
    if (!row || row.ended_at !== null) return NO_NEWS;
    const id = row.session_id;
    const step = titleStep(row, title, canShow);
    switch (step.do) {
      case 'nothing':
        return NO_NEWS;
      case 'seen':
        db.prepare('UPDATE agents SET title = :title, title_set = :title WHERE session_id = :id').run({ id, title });
        return NO_NEWS;
      case 'show':
        db.prepare('UPDATE agents SET title = :title, title_set = name WHERE session_id = :id').run({ id, title });
        return { renamed: null, show: row.name };
      case 'follow':
        endGoneHolder(ctx, step.base);
        return rename(ctx, row, { name: freeName(db, step.base, id), auto: false, from: 'harness', title, titleSet: null }, step.base);
      case 'drop': {
        const harness = row.harness === null ? null : { kind: row.harness, pid: row.harness_pid };
        const name = chooseDefaultName(db, { stem, now: ctx.now(), self: id, harness });
        return rename(ctx, row, { name, auto: true, from: null, title: null, titleSet: null }, null);
      }
    }
  });
}
