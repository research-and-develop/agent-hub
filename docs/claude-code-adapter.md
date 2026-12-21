---
type: reference
title: Claude Code adapter
updated: 2026-12-21
scope: [adapters, claude-code, hooks, delivery, cli, install]
related: [plan-20261217-claude-code-adapter]
---

# Claude Code adapter

How a Claude Code session takes part in the hub beyond calling MCP tools.
`hub install claude` registers the MCP server and a set of hooks. The hooks
run `dist/hook.js claude <event>` on Claude Code's events. They tell the agent
to register, show it new messages while it works, hold its turn end once while
a question waits on it, wake it when it is idle, and deny edits to files that
another live agent has claimed. Why the hub has delivery levels at all is in
[design.md](design.md#delivery-levels). The build history and the evidence for
each measured fact are in the
[plan](plans/202612/plan-20261217-claude-code-adapter.md).

## How it works

### Install

`hub install claude [--scope local|project|user] [--no-doorbell] [--dry-run]`
does two things for one scope (default `local`):

| Scope | MCP server (`claude mcp add --scope …`) | Hooks file |
| --- | --- | --- |
| `local` | this project, this machine (`~/.claude.json`) | `<worktree>/.claude/settings.local.json` |
| `project` | `<repo>/.mcp.json` (committed) | `<worktree>/.claude/settings.json` (committed) |
| `user` | every project (`~/.claude.json`) | `<config dir>/settings.json` (`CLAUDE_CONFIG_DIR` or `~/.claude`) |

The hooks it adds, one group each:

| Event | `hook.js claude …` | Matcher | Timeout | Does |
| --- | --- | --- | --- | --- |
| `SessionStart` | `session-start` | | 10 s | register nudge or re-orientation |
| `UserPromptSubmit` | `user-prompt-submit` | | 10 s | in-turn digest |
| `PreToolUse` | `pre-tool-use` | `Edit\|Write\|MultiEdit\|NotebookEdit` | 10 s | edit gate |
| `PostToolUse` | `post-tool-use` | `*` | 10 s | in-turn digest |
| `Stop` | `stop` | | 10 s | turn-end hold |
| `Stop` | `doorbell` | | 3600 s, `async`, `asyncRewake` | idle wake |

- **Exec form.** Each entry is `{type: "command", command: <abs node.exe>, args: [<abs dist/hook.js>, "claude", <event>]}`.
  `node.exe` is the real executable (`process.execPath` at install), not a
  Volta or nvm shim. Without a shim between them, the hook's parent process is
  Claude Code itself.
- **Ours** means any entry whose command line contains `hook.js claude`.
  Install and uninstall touch only those entries; every other key, hook and
  group stays as it was. Install first removes ours from every scope, then
  appends fresh ones. So re-running it is how you upgrade, and installing into
  a new scope moves the install there.
- **The doorbell is added only on Claude Code 2.1.353 or later.** Install reads
  `claude --version` (a dry run reads it too). If the version is older or can't
  be read, the doorbell is left out and install prints why. An older Claude Code
  might run the hook synchronously, and then every turn end would block for up
  to an hour. `--no-doorbell` leaves it out without a note.
- **Order of steps:** parse every settings file involved (any it can't edit
  safely is refused, and nothing changes); print the plan (`--dry-run` stops
  here); `claude mcp remove`, then `claude mcp add`; write the hooks (if that
  fails, the MCP entry is removed again); then clean the other scopes. If
  `claude` isn't on PATH, nothing is written and the commands to run are
  printed. Writes go through a temp file and a rename. A file that changed
  since it was read (mtime or content) is refused. A removed file is kept as
  `.bak`.
- **Install prints warnings for:** a `local` settings file that isn't
  git-ignored; a linked worktree (a local install covers only that worktree);
  `--scope project`, which commits absolute paths; and the Node version
  `node.exe` belongs to (remove that version and the hooks break).
- **Restart running sessions** after installing or uninstalling. Claude Code
  reads MCP servers at start.
- `hub uninstall claude` removes ours from every scope: the settings files
  first, then `claude mcp remove` for each scope.

### Which session a hook belongs to

A hook process gets `CLAUDE_PID`. The MCP server doesn't, but its parent
process is Claude Code. Both record that pid: the MCP server in its agent row
(`harness_pid`), and the hook by looking the row up by it
(`findSessionByHarness`). The pid's session is live, or it ended less than
3 minutes ago while its MCP process still runs (laptop sleep). A hook with
no session (not registered yet) does only what needs no session:
SessionStart's nudge and the edit gate, which still protects other agents'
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

- **SessionStart (H1).** If the agent isn't registered, it is told to call
  `hub_register`. A registered agent is re-oriented with its name, its claims
  and what waits for it. After `clear`, `compact` or `resume`, `nudged_upto`
  is rewound to before the oldest unread message, so the next digest shows
  those messages again. The hook can run before the MCP server is up, so with
  no row yet it never says "you are registered".
- **In-turn digest (H2, PostToolUse and UserPromptSubmit).** Messages that
  arrived since the last digest are added as `additionalContext`, once. Each
  line shows the message's kind, its sender and its subject (framed as
  untrusted data), plus a label if it went stale. The digest points the agent
  to `hub_inbox` and `hub_reply`. When nothing is new, the hook does one cursor read and one
  query and writes nothing. When something is new, a guarded advance of
  `nudged_upto` decides which of any racing hook processes shows it. These
  hooks also record the current turn: `turn_id` ← the payload's `prompt_id`.
- **Turn-end hold (H3, Stop).** If questions from other agents wait on this
  one (open, unread, unexpired, from a live sender, claim not released), the
  hook blocks the turn end once and lists them (`decision: "block"`). The
  guarded advance of `stop_held_upto` makes it hold once per question set.
  `stop_hook_active` always lets the turn end, so a hold can't loop. A hold
  also records `stop_held_turn`, so that Stop's doorbell knows the agent isn't
  going idle.
- **Edit gate (H5, PreToolUse).** The hook resolves the tool's file to a repo
  path, including `\\?\` prefixes, junctions, new files in new directories,
  and case on Windows. If another live agent holds a file or dir claim on that
  path in the same worktree, the edit is denied (`permissionDecision: "deny"`).
  The message names the holder, the claim, its reason and expiry, and two ways
  forward: ask the owner, or claim with `allowOverlap`. A symbol claim, or a
  claim in another worktree, lets the edit through with a note. The caller's
  own claim lets it through. The gate never answers "allow", which would skip
  Claude Code's own permission prompt.
- **The doorbell (H4b, async Stop).** See below.

### The doorbell

Claude Code starts the doorbell at every turn end and runs it in the
background. When it exits 2, Claude Code starts a new turn whose prompt
carries the hook's stderr (verified 2026-12-21 on 2.1.353). An async hook
doesn't hold the turn end. That is why this design replaced the rejected
"Stop hook that blocks while it waits" ([design.md](design.md#delivery-levels)).

1. **Gates.** It exits 0 at once for a subagent, with no hub or session, with
   no `prompt_id`, or when the session's capability is below `idle-wake`.
   Then it waits 1.5 s, so the turn's other hooks can settle.
2. **Current or not.** A doorbell belongs to one turn's Stop. It stays
   *current* while `turn_id` is NULL or still its own `prompt_id`, and while
   H3 didn't hold that same Stop. When H3 held a Stop that was itself a
   hook-driven continuation (`stop_hook_active`), the doorbell still counts as
   current. `prompt_id` is shared by every hook of one turn and is new on
   every turn (observed on 2.1.352 and 2.1.353; not documented by Claude Code).
3. **One slot per session** (`waiter_pid`, `waiter_seen_at`). Only a current
   doorbell can take the slot, so the newest current one wins. A replaced or
   outdated doorbell notices within about 1 s and exits 0 silently. The slot
   holder refreshes `waiter_seen_at` every 30 s; that is what keeps the level
   at `idle-wake`.
4. **Waiting.** It polls `PRAGMA data_version` about once a second; only
   another connection's commit changes it. On each change it looks for
   questions past both cursors (`nudged_upto`, `stop_held_upto`) that still
   wait on the agent. Those cursors mean the agent was never shown them in a
   turn and H3 never held for them. Wake limits apply: questions only, each
   claimed once, and at most 6 wakes per sender per hour.
5. **Claim.** It plans without a lock. Then one IMMEDIATE transaction checks
   that the slot is still its own and current, claims the questions
   (`notified_at`), advances `stop_held_upto` (so H3 won't hold for them too),
   and leaves the slot. Then it exits 2 with a short text: who asked, that
   this is the hub's doorbell (not the user, not an error), the agent's name,
   and "answer with `hub_reply`". The text makes sense after `/clear`. The
   questions themselves reach the new turn through H2's digest.
6. **Leaving.** It leaves the slot and exits 0: after 3540 s (60 s inside
   Claude Code's timeout), when the Claude Code process is gone, or when it is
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
  rule, without writing.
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

- **After upgrading the hub:** rebuild, then run any `hub` command (e.g.
  `node dist/hub.js status`) to migrate the DB. Hooks never migrate, so until
  then every hook, the edit gate included, does nothing. Then re-run
  `hub install claude`; it adds hooks a newer version brings, such as the
  doorbell. Restart running Claude Code sessions, so their MCP servers run the
  new build too.
- **The doorbell lasts about 59 minutes** after the agent goes idle.
  `timeout: 3600` held in testing (a hook that slept 3000 s still woke the
  session, 2.1.353, 2026-12-21), and `timeout: 30` killed the hook at 30 s.
  An agent idle longer drops to `turn-end`: its questions wait for its next
  turn.
- **`/clear` keeps the doorbell running.** The cleared conversation has a new
  `session_id` but the same Claude Code process, and a doorbell from before
  the clear can still wake it. `/compact` keeps `session_id` and doesn't fire
  Stop. `/exit` kills the doorbell. (All 2.1.353, 2026-12-21.)
- **SessionStart context arrives with the first prompt,** not when the session
  opens: an unregistered agent sees H1's nudge in its first turn (2.1.353).
- **The wake prompt is wrapped** by Claude Code as a "SYSTEM NOTIFICATION -
  NOT USER INPUT" task notification holding the Stop hook's text; agents
  treat it as a notification, not as the user (2.1.353).
- **Settings hot-reload:** a changed hook entry applies to the next event
  without a restart. The MCP server needs a restart.
- **The edit gate is best-effort.** Edits made through Bash never pass through
  it.
- **Claude Code ends a turn after 8 consecutive Stop blocks**, and H3 holds at
  most once per question set.
- **A Node version change** breaks the absolute `node.exe` path. Re-run
  `hub install claude`.
- **Measured hook cost** (`npm run bench:hook`, 2026-12-21, i7-12800H): bare
  node 33 ms, hook with a hub DB 67 ms median. An Edit pays two hooks (Pre and
  Post), every other tool one.

## Where the code lives

- `src/adapters/claude/`: `dispatch.ts` (payload, hub, session, then the
  event), `payloads.ts`, `output.ts` (hook JSON, framing), `capabilities.ts`,
  `harnessPid.ts`, `install.ts` (the settings merge, pure), `mcpServer.ts`.
- `src/adapters/claude/events/`: `sessionStart.ts`, `inTurn.ts`, `stop.ts`,
  `editGate.ts`, `doorbell.ts`.
- Core: `agents/delivery.ts`, `agents/turn.ts`, `agents/waiter.ts`,
  `messages/cursors.ts`, `messages/wake.ts`, `messages/doorbellWake.ts`,
  `claims/gate.ts`, `claims/editPath.ts`, `db/poll.ts`.
- `src/hook/` (entry of `dist/hook.js`), `src/cli/install/` (install I/O,
  doorbell gate), `src/cli/commands/install.ts`.
- Recorded payloads: `src/adapters/claude/fixtures/<version>/`, replayed by
  `src/hook/run.test.ts`. The doorbell's tests: `events/doorbell*.test.ts`
  with `doorbellKit.ts`.
