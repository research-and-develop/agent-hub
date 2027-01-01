---
type: reference
title: Claude Code adapter
updated: 2027-01-01
scope: [adapters, claude-code, hooks, delivery, cli, install]
related: [plan-20261217-claude-code-adapter, plan-20261221-machine-wide-hub, codex-adapter]
---

# Claude Code adapter

How a Claude Code session takes part in the hub beyond calling MCP tools.
`hub install claude` registers the MCP server, allows its tools and adds a set
of hooks, for every project by default. The hooks run
`dist/hook.js claude <event>` on Claude Code's events. They keep the agent's hub
name and its session's name in Claude Code the same, tell the agent that name,
show it new messages while it works, hold its turn end once while
a question waits on it, wake it when it is idle (for a question, or for the
answer to one it asked), and deny edits to files that
another live agent has claimed. Why the hub has delivery levels at all is in
[design.md](design.md#delivery-levels). The build history and the evidence for
each measured fact are in the
[adapter plan](plans/202612/plan-20261217-claude-code-adapter.md) and the
[machine-wide hub plan](plans/202612/plan-20261221-machine-wide-hub.md).

## How it works

### Install

`hub install claude [--scope user|local|project] [--node node|<path>] [--no-doorbell] [--no-allow] [--dry-run]`
adds the MCP server, the hooks and an allow rule for one scope (default `user`).
`user` works from any folder; the other two must run inside the repo.

| Scope | MCP server (`claude mcp add --scope …`) | Settings file (hooks, allow rule) |
| --- | --- | --- |
| `user` | every project (`~/.claude.json`) | `<config dir>/settings.json` (`CLAUDE_CONFIG_DIR` or `~/.claude`) |
| `local` | this project, this machine (`~/.claude.json`) | `<worktree>/.claude/settings.local.json` |
| `project` | `<repo>/.mcp.json` (committed) | `<worktree>/.claude/settings.json` (committed) |

The hooks it adds, one group each:

| Event | `hook.js claude …` | Matcher | Timeout | Does |
| --- | --- | --- | --- | --- |
| `SessionStart` | `session-start` | | 10 s | how the session joins, or re-orientation; its name |
| `UserPromptSubmit` | `user-prompt-submit` | | 10 s | in-turn digest; the session's name |
| `PreToolUse` | `pre-tool-use` | `Edit\|Write\|MultiEdit\|NotebookEdit` | 10 s | edit gate |
| `PostToolUse` | `post-tool-use` | `*` | 10 s | in-turn digest |
| `Stop` | `stop` | | 10 s | turn-end hold |
| `Stop` | `doorbell` | | 24 h, `async`, `asyncRewake` | idle wake |
| `SessionStart` | `start-doorbell` | | 24 h, `async`, `asyncRewake` | idle wake before the first turn; the session's name, once it has joined |

- **Exec form.** Each entry is `{type: "command", command: <node>, args: [<abs dist/hook.js>, "claude", <event>]}`.
  `<node>` is the Node chosen at install ([Which Node](#which-node)). Nothing
  sits between the two, so the hook's parent process is Claude Code itself.
- **The allow rule** is `mcp__agent-hub` in `permissions.allow`: every hub tool
  runs without an approval prompt (verified 2.1.353, and live in manual mode on
  2.1.355, 2026-12-22). A `deny` rule still wins, so a repo can switch off a hub
  tool for itself. `--no-allow` leaves the rule out and removes an earlier one.
- **Ours** means that exact rule, and any hook whose command line contains
  `hook.js claude`. Install and uninstall touch only those entries; every other key, hook and
  group stays as it was. Install first removes ours from every scope, then
  appends fresh ones. So re-running it is how you upgrade, and installing into
  a new scope moves the install there.
- **The doorbell is added only on Claude Code 2.1.353 or later.** Install reads
  `claude --version` (a dry run reads it too). If the version is older or can't
  be read, the doorbell is left out and install prints why. An older Claude Code
  might run the hook synchronously, and then every session start and turn end
  would block until its time limit. `--no-doorbell` leaves it out without a note.
- **Order of steps:** run the chosen Node once and parse every settings file
  involved (a Node that won't do, or a file it can't edit safely, is refused, and
  nothing changes); print the plan (`--dry-run` stops
  here); `claude mcp remove`, then `claude mcp add`; write the hooks and the
  allow rule (if that fails, the MCP entry is removed again); then clean the other scopes. If
  `claude` isn't on PATH, nothing is written and the commands to run are
  printed. Writes go through a temp file and a rename. A file that changed
  since it was read (mtime or content) is refused. A removed file is kept as
  `.bak`.
- **Install prints warnings for:** a `local` settings file that isn't
  git-ignored; a linked worktree (a local install covers only that worktree);
  `--scope project`, which commits absolute paths and the allow rule; a Node
  that could go away or change later ([Which Node](#which-node));
  existing hooks whose `hook.js` or `node.exe` is gone (`hub status` reports
  those too); and, for a `user` install, other projects that still have a `local`
  one, where the hooks could run twice. It prints the command that removes it.
- **Restart running sessions** after installing or uninstalling. Claude Code
  reads MCP servers at start.
- `hub uninstall claude` removes ours from every scope: the settings files
  first, then `claude mcp remove` for each scope. `--scope <scope>` removes one
  scope only: use it to clear a project's leftover `local` install, because plain
  uninstall would remove the `user` one too.

### Which Node

The hooks and the MCP entry record the same Node. The hub needs Node 24 or later
(`MIN_NODE_MAJOR`), also in a project that uses an older one.

| Install with | Records | Good for |
| --- | --- | --- |
| no option, first install | the Node running the install, links resolved | almost everyone |
| no option, installed before | the Node recorded then | updates: `npm run update:live` keeps a `--node` choice |
| `--node node` | `node`, looked up on PATH at every start | a PATH whose Node is always 24 or later |
| `--node <full path>` | that path exactly as given | a link meant to survive upgrades: Scoop's `apps\nodejs\current\node.exe`, fnm's `aliases\default\node.exe` |

- **The recorded Node is kept** until you pass another `--node`, also when the
  install moves to another scope. It is read from our hooks, first in the target
  scope. If it is gone, too old or a launcher by now, the Node running the
  install replaces it. The plan says which of the two happened. Other options
  aren't remembered.
- **Links are resolved by default** because a version manager moves them: fnm
  repoints a shell's own link on `fnm use`, and NVM for Windows has one link for
  the whole machine. A recorded link would take the hub along to an older Node.
- **Install runs the chosen Node once,** in a dry run too. It refuses one that is
  missing, older than 24, or started by a launcher such as Volta's `node`: the
  MCP server's parent would then be the launcher, and hooks couldn't find their
  session.
- **When the recorded version is removed,** the hooks and the MCP server stop
  until you re-run `hub install claude`. `hub status` reports a recorded file
  that is gone. It can't check a bare `node`.
- **When a `--node` choice leads to an older Node later,** the hub is off in that
  session and nothing breaks. SessionStart tells the user in one line
  (`systemMessage`), the other hooks do nothing, and the MCP server exits with the
  same line in its log.
- **Checked** on Claude Code 2.1.358 (2026-12-24): a bare `node` and a path
  through a junction both work for the hooks and for the MCP server, whose parent
  is Claude Code either way. A `node.exe` in the project folder isn't picked up instead
  (Claude Code sets `NoDefaultCurrentDirectoryInExePath`). Node 18, 20 and 22 give
  the one line. No version manager was installed here: what this section says
  about them comes from their source code and docs. Since then the hub has run on
  fnm's `aliases\default\node.exe` (fnm 1.39.0, Node 26.15.1, same day): hooks, MCP
  server and doorbell work.

### How a session joins

The MCP server registers its session as soon as Claude Code connects to it. The
name is the first of these that applies:

1. `AGENT_HUB_NAME`, if set.
2. A default name, `<project-folder>-<n>` (outside a repo, the current folder's
   name) with the lowest free `n`. All worktrees of a repo share its name.
3. None with `AGENT_HUB_AUTO_REGISTER=0`: the session joins only when the agent
   calls `hub_register`.

A default name lasts until the session has a better one ([Names](#names)).
Names are unique among the live agents on the machine. A second MCP server for
the same Claude Code process (a `claude mcp` health check, a reconnect) doesn't
join under a default name while the first one lives.

A session's project is the repo it registered in and doesn't change when its cwd
does. Outside a repo it has none. Such a session can list and message agents, be
woken and claim resources; claiming a path needs a repo.

### Names

An agent's hub name and its session's name in Claude Code are kept the same. Who
chose it decides which side follows (`agents.name_from`):

| Chosen by | On the hub | In Claude Code |
| --- | --- | --- |
| the user, in Claude Code (`claude -n`, `/rename`) | follows it | as the user set it |
| the agent (`hub_register`), in a session without a name there | the agent's pick | shows it from the next prompt on |
| the user, with `AGENT_HUB_NAME` | that name, always | left alone |
| nobody | a default name | left alone |

- **How the hub learns it.** The payloads of SessionStart and UserPromptSubmit
  carry the name (`session_title`), and a UserPromptSubmit hook can set one
  (`sessionTitle`, asked for from 2.1.358 on). A title that Claude Code generates
  isn't in the payload: such a session counts as unnamed. The MCP server can't
  see the name, so it joins under a default one, which the start doorbell
  replaces within about a second; without a doorbell the first prompt does.
- **Made into a hub name:** a valid hub name stays as it is, anything else
  becomes its slug ("Fix the login bug!" → `fix-the-login-bug`). Only a-z and
  digits survive; when no letter does, the session counts as unnamed on the hub.
  While another live session has the name, the newcomer gets `-2`, `-3`… and
  keeps that.
- **A name the user chose stays.** `hub_register` then records the task and says
  why the name didn't change. A name the session already has when its MCP server
  starts (a resume, a restart) counts as the user's.
- **When the name goes away,** the session gets a default one again: after
  `/clear <name>`, which names the conversation you leave, or `/resume` of one
  without a name. Plain `/clear`, `/compact`, `--resume` and `--fork-session` keep
  the name (all four seen on 2.1.358, 2026-12-24).
- **A resumed session** gets its name back, and the open questions sent to it
  while it was live, within one repo
  ([why only there](design.md#phase-2b-decisions)).
- **A former name still leads to the session** while it lives (`former_names`):
  a message sent to it arrives, and the sender is told the new name. No new
  session gets it as a default name. Another session that is given the name by
  its user or its agent gets it, and the old link ends.
- **Never over the user's name.** Claude Code drops a hook's title when the prompt
  is interrupted or blocked (seen on 2.1.358). So the hub remembers the title it
  last saw (`agents.title`) and the one it last asked for (`title_set`)
  separately, and takes any other one as the user's.

### Which session a hook belongs to

A hook process gets `CLAUDE_PID`. The MCP server doesn't, but its parent
process is Claude Code. Both record that pid: the MCP server in its agent row
(`harness_pid`), and the hook by looking the row up by it
(`findSessionByHarness`). The pid's session is live, or it ended less than
3 minutes ago while its MCP process still runs (laptop sleep). A hook with
no session (not joined yet) does only what needs no session:
SessionStart's note and the edit gate, which still protects other agents'
claims. H2, H3 and the doorbell ignore subagent payloads (`agent_id` set).

### Delivery level

`agents.delivery` is computed, never declared
(`core/agents/delivery.ts`):

```
min(capability(version), hooks ran ? (doorbell slot live ? idle-wake : turn-end) : pull)
```

- **capability:** `capabilities.ts` maps Claude Code versions to levels:
  2.1.352 → `turn-end`, 2.1.353 → `idle-wake`. An unknown or older version
  is `pull`. The version comes from the MCP client's `clientInfo`.
- **hooks ran:** `hook_seen_at`, refreshed at most every 5 minutes.
- **doorbell slot live:** `waiter_pid` is alive, and `waiter_seen_at` is under
  2 minutes old.

`hub agents` shows each session's level and its last hook. It also flags a
Claude Code session that has described its task but whose hooks never ran
("are the agent-hub hooks installed?").

### The hooks

- **SessionStart (H1).** An agent with no row yet is told how it joins (above)
  and who is live: this project's agents by name, then a count of the others. A
  registered agent is re-oriented with its name (the one the session has now),
  its claims and what waits for it; one with a default name and no task yet is
  also told how to rename itself. After `clear`, `compact` or `resume`, `nudged_upto`
  is rewound to before the oldest unread message, so the next digest shows
  those messages again. The hook can run before the MCP server is up, so with
  no row yet it never says "you are registered".
- **In-turn digest (H2, PostToolUse and UserPromptSubmit).** Messages that
  arrived since the last digest are added as `additionalContext`, once. Each
  line shows the message's kind, its sender and its subject (framed as
  untrusted data), plus a label if it went stale. The digest points the agent
  to `hub_inbox` and `hub_reply`. Messages that `hub_inbox` listed count as shown
  too, so they neither come again nor wake the agent. When nothing is new, the hook does one cursor read and one
  query and writes nothing. When something is new, a guarded advance of
  `nudged_upto` decides which of any racing hook processes shows it. These
  hooks also record the current turn: `turn_id` ← the payload's `prompt_id`.
  A prompt first brings the [name](#names) in line, and tells the agent when its
  own changed.
- **Turn-end hold (H3, Stop).** If questions from other agents wait on this
  one (open, unread, unexpired, from a live sender, claim not released), the
  hook blocks the turn end once and lists them (`decision: "block"`). The
  guarded advance of `stop_held_upto` makes it hold once per question set.
  `stop_hook_active` always lets the turn end, so a hold can't loop. A hold
  also records `stop_held_turn`, so that Stop's doorbell knows the agent isn't
  going idle.
- **Edit gate (H5, PreToolUse).** The hook resolves the tool's file to a repo
  path, including `\\?\` prefixes, junctions, new files in new directories,
  and case on Windows. It checks the claims of the *file's* project, which can
  differ from the session's; a file outside any repo isn't checked. If another
  live agent holds a file or dir claim on that path in the same worktree, the edit is denied (`permissionDecision: "deny"`).
  The message names the holder, the claim, its reason and expiry, and two ways
  forward: ask the owner, or claim with `allowOverlap`. A symbol claim, or a
  claim in another worktree, lets the edit through with a note. The caller's
  own claim lets it through. The gate never answers "allow", which would skip
  Claude Code's own permission prompt.
- **The doorbell (H4b, async Stop).** See below.

### The doorbell

Claude Code starts a doorbell when a session starts and at every turn end, and
runs it in the background. When it exits 2, Claude Code starts a new turn whose prompt
carries the hook's stderr (verified 2026-12-21 on 2.1.353). An async hook
doesn't hold the turn end. That is why this design replaced the rejected
"Stop hook that blocks while it waits" ([design.md](design.md#delivery-levels)).

1. **Gates.** It exits 0 at once for a subagent, with no hub, after a
   compaction, when a Stop has no session or no `prompt_id`, or when the
   session's capability is below `idle-wake`. The one started with the session
   can run before the MCP server is up, so it waits up to 2 minutes for the
   session to join, and then gives it its [name](#names). Then it waits 1.5 s, so
   the turn's other hooks can settle.
2. **Current or not.** A doorbell belongs to one turn's Stop. It stays
   *current* while `turn_id` is NULL or still its own `prompt_id`, and while
   H3 didn't hold that same Stop. When H3 held a Stop that was itself a
   hook-driven continuation (`stop_hook_active`), the doorbell still counts as
   current. `prompt_id` is shared by every hook of one turn and is new on
   every turn (observed on 2.1.352 and 2.1.353; not documented by Claude Code).
   The one started with the session is current until its first turn shows up
   (`turn_id` or `stop_held_turn` set). After a `/clear` in a session that has
   had turns it leaves at once: the last Stop's doorbell still waits.
3. **One slot per session** (`waiter_pid`, `waiter_seen_at`). Only a current
   doorbell can take the slot, so the newest current one wins. A replaced or
   outdated doorbell notices within about 1 s and exits 0 silently. The slot
   holder refreshes `waiter_seen_at` every 30 s; that is what keeps the level
   at `idle-wake`.
4. **Waiting.** It polls `PRAGMA data_version` about once a second; only
   another connection's commit changes it. On each change it looks for
   questions that still wait on the agent, and answers to questions it asked,
   past both cursors (`nudged_upto`, `stop_held_upto`). Those cursors mean the
   agent was never shown them in a turn and H3 never held for them. Wake
   limits apply: never a plain notice, each message claimed once, and at most
   6 wakes per sender per hour.
5. **Claim.** It plans without a lock. Then one IMMEDIATE transaction checks
   that the slot is still its own and current, claims the messages
   (`notified_at`), advances `stop_held_upto` (so H3 won't hold for them too),
   and leaves the slot. Then it exits 2 with a short text: who asked, that
   this is the hub's doorbell (not the user, not an error), the agent's name,
   and what to do: "answer with `hub_reply`", or read the answer. The text makes sense after `/clear`. The
   messages themselves reach the new turn through H2's digest.
6. **Leaving.** It leaves the slot and exits 0: a minute before
   Claude Code's timeout, when the Claude Code process is gone, or when it is
   no longer current. A sweep (laptop sleep) doesn't end it; it waits,
   claiming nothing, until the heartbeat revives the row. After an MCP server
   restart it moves to the session's new row. An error is logged and retried
   on the next check.

`hub wait [--agent <name>]` is the same wait as a CLI command, for other
harnesses and for use by hand. It never takes the slot.

## Key contracts & invariants

- **Hooks fail open.** Any error, a missing hub, or a DB at another schema
  version gives no output and exit 0. The doorbell is the one exception: it
  exits 2 on a claimed wake, with exactly the wake text on stderr and nothing
  on stdout. Its log lines are held and dropped
  ([development.md](development.md#hooks-and-cli-commands)).
- **Hooks never migrate, never sweep, never spawn git, never revive** a session
  (`openForHook`; walk-only git dirs). Liveness is read with the sweep's own
  rule, without writing. One exception: a session that takes a name ends the one
  that still has it, if that one's MCP server process is gone.
- **Each message is shown once per purpose.** The cursors on message rowids
  (`nudged_upto`, `stop_held_upto`) are advanced only by a guarded
  `UPDATE … WHERE cursor IS :seen`; only the hook whose update changed the row
  speaks. A digest or wake lost to a crash after the advance is not retried.
  The MCP unread nudge and `hub_inbox` still show the message.
- **Another agent's text is data.** Subjects are cleaned, cut, quoted and
  attributed (`output.ts`). Permissions never transfer: a woken agent acts for
  its peer, so anything its own permissions block goes back to the human.
- **The doorbell takes the write lock only** to take the slot, refresh it and
  claim a wake. H2's common case (nothing new) takes no lock.
- **Hook output stays small:** SessionStart under 600 characters, digests
  capped in lines.

## Gotchas

- **One stale build silences hooks everywhere.** All projects share one DB, so
  once any build migrates it, the hooks of an older build do nothing.
  SessionStart says so and names both schema versions.
- **Opt-outs aren't remembered.** Re-running install without `--no-allow` or
  `--no-doorbell` adds the rule or the doorbell again.
- **A hand-written `mcp__agent-hub` rule** can't be told from ours, so uninstall
  removes it.
- **After upgrading the hub:** run `npm run update:live` in agent-hub. It
  builds, migrates the DB and re-installs, which adds hooks a newer version
  brings. Hooks never migrate, so between a build that changes the schema and
  the migration every hook, the edit gate included, does nothing. Then restart
  the sessions `hub status` lists: their MCP servers still run the old build.
  See [Updating the live hub](development.md#updating-the-live-hub).
- **The doorbell lasts about 24 hours** after the agent goes idle. Claude Code
  enforces `timeout` on these hooks (`timeout: 30` killed one at 30 s) and
  documents no maximum. With the 24 h timeout set, a hook that waited 62 minutes
  still woke its session (2026-12-23); a full day is untested. An agent idle
  longer drops to `turn-end`: its messages wait for its next turn. Each idle
  session keeps one waiting `node` process.
- **`/rename` runs no hook,** so the hub follows at the session's next prompt or
  wake. The same goes for a reconnect of the MCP server (`/mcp`): until then the
  session has a default name.
- **A name the agent picked replaces the generated title** in the tab and in the
  `/resume` list. `/rename` changes it for good.
- **Another hook that sets `sessionTitle`** counts as the user naming the session.
- **An interrupted turn leaves the session unwakeable** until its next turn
  ends: Claude Code doesn't run Stop after an interrupt, and the turn retired
  the doorbell before it. Its messages show in its next turn.
- **SessionStart's doorbell was tested on 2.1.355 to 2.1.357** (2026-12-23): it
  doesn't delay the first prompt, and its exit 2 starts a turn in a session
  that had none. Install adds it from 2.1.353 on, like the Stop one.
- **`/clear` keeps the doorbell running.** The cleared conversation has a new
  `session_id` but the same Claude Code process, and a doorbell from before
  the clear can still wake it. `/compact` keeps `session_id` and doesn't fire
  Stop. `/exit` kills the doorbell. (All 2.1.353, 2026-12-21.)
- **SessionStart context arrives with the first prompt,** not when the session
  opens: the agent sees H1's note in its first turn (2.1.353).
- **The wake prompt is wrapped** by Claude Code as a "SYSTEM NOTIFICATION -
  NOT USER INPUT" task notification holding the Stop hook's text; agents
  treat it as a notification, not as the user (2.1.353).
- **Settings hot-reload:** a changed hook entry applies to the next event
  without a restart. The MCP server needs a restart.
- **The edit gate is best-effort.** Edits made through Bash never pass through
  it.
- **Claude Code ends a turn after 8 consecutive Stop blocks**, and H3 holds at
  most once per question set.
- **Removing the recorded Node version** stops the hooks and the MCP server.
  Re-run `hub install claude` ([Which Node](#which-node)).
- **Measured hook cost** (`npm run bench:hook`, 2026-12-21, i7-12800H): bare
  node 33 ms, hook with a hub DB 67 ms median. An Edit pays two hooks (Pre and
  Post), every other tool one. It varies with the machine's load: with 20 MCP
  servers running on 2026-12-22, the edit gate's p95 was 110 to 184 ms in four
  runs, over the 150 ms target in three of them.

## Where the code lives

- `src/adapters/claude/`: `dispatch.ts` (payload, hub, session, then the
  event), `payloads.ts`, `output.ts` (hook JSON), `capabilities.ts`,
  `title.ts` (the session's name), `harnessPid.ts`, `install.ts` and
  `permissions.ts` (the settings merge and the allow rule, pure), `mcpServer.ts`.
- `src/adapters/claude/events/`: `sessionStart.ts`, `inTurn.ts`, `stop.ts`,
  `editGate.ts`, `doorbell.ts`.
- `src/adapters/shared/`: the texts and decisions other harnesses use too
  (framing, digest, hold, gate, orientation, versions, the hook's hub context).
- Core: `project.ts`, `agents/names.ts` (who chose a name, and what `hub_register` may change),
  `agents/title.ts` (following the session's name), `agents/formerNames.ts`,
  `agents/defaultName.ts`, `agents/delivery.ts`, `agents/turn.ts`, `agents/waiter.ts`,
  `messages/cursors.ts`, `messages/wake.ts`, `messages/doorbellWake.ts`,
  `claims/gate.ts`, `claims/editPath.ts`, `db/poll.ts`.
- `src/hook/` (entry of `dist/hook.js`), `src/cli/install/` (install I/O,
  doorbell gate, `chooseNode.ts` and `askNode.ts`), `src/cli/commands/install.ts`,
  `src/core/nodeVersion.ts` (the oldest Node, and the line an older one prints).
- Recorded payloads: `src/adapters/claude/fixtures/<version>/`, replayed by
  `src/hook/run.test.ts`. The doorbell's tests: `events/doorbell*.test.ts`
  with `doorbellKit.ts`.
