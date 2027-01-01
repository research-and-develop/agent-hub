# agent-hub design

Distilled from the design discussion of 2026-09-25 → 2026-09-28. This is the
reference for what the hub is and why; `AGENTS.md` holds the working rules.

## Problem

Several agent sessions (often 3+) work on one machine at once, in different
areas of one repo or in different repos. When one hits something it didn't cause (an uncommitted
file, a test failing with no link to its change, a DB lock it didn't take),
today it guesses or "fixes" someone else's half-done work. It should **ask
the owner**, and the owner's answer should settle it.

Claude Code's built-in `ListAgents` / `SendMessage` cover Claude-only
setups. The hub generalises that to every major harness and adds what none
of them have: **claims**.

A2A was considered and rejected: it solves cross-vendor discovery over a
network. Here all agents share one machine and one database, and often one repo.

## Core model

| Concept | What it is |
| --- | --- |
| **Project** | The repo a session works in, identified by its git common dir, so every worktree of a repo is one project. Fixed when the session registers; none outside a repo. |
| **Agent** | A registered session: name (its address), project, harness kind, pid, worktree, branch, HEAD, one-line task, heartbeat. A name is held by at most one *live* session on the machine. |
| **Message** | A `question` (wants a reply, has a wait deadline) or a `notice` (FYI). Threaded, optionally `about` a target, records the sender's HEAD. |
| **Claim** | "I am working on X, because Y, until T." Advisory, with a TTL; renewed or released. Scoped to its project, except a resource claim, which is machine-wide. |
| **Target** | What a claim or message is about: `file`, `dir`, `symbol` (`path#name`: the "areas" idea, which survives edits where line numbers don't), or `resource` (`res:db/…`, `res:port/…`: shared non-file things). |

The first real collision that motivated this was a **resource** (a lock on
a DB table), which a file-only claims board would never have caught.

## Architecture

- **Storage:** one SQLite file per machine: `%LOCALAPPDATA%\agent-hub\hub.db`
  on Windows (not roamed, not synced by OneDrive), `~/.agent-hub/hub.db`
  elsewhere. `node:sqlite` (built in, no native build), WAL, busy timeout. It
  replaced one file per repo, which cut agents off from other projects and from
  sessions outside a repo. Claude Code's built-in messaging has no such limit,
  so agents had a reason to skip the hub.
- **No daemon.** Each agent spawns its own stdio MCP process. Every process
  opens the same file, so there's no port, no firewall prompt and no crash
  recovery to handle.
- **One way into the data.** The MCP server, the CLI and the adapters all go
  through `src/core`.
- **Bundled entry points.** Hooks run on every agent tool call, so
  `dist/hook.js` is a single minified file with no dependencies: 67 ms median
  with a hub DB against 33 ms for bare `node` (2026-12-21, i7-12800H). The
  machine-wide file added no measurable cost (2026-12-22, alternating runs of
  both builds: 84 ms each, bare `node` 42 ms), and 20 servers heartbeating on it
  added about 7 ms to the edit gate's median. Replacing zod with `src/core/z`
  cut the file from 508 KB to 65 KB and the hook's median from 80 to 56 ms
  (2026-12-23, alternating runs, bare `node` 37 ms).

## Delivery levels

An MCP server can only answer when an agent calls one of its tools; it can't
push a message into a conversation. Delivery therefore comes in levels, each
adapter declares the highest one it supports for each verified harness
version, and everything else falls back to the level below:

| Level | Meaning | Mechanism |
| --- | --- | --- |
| `pull` | Agent reads its inbox by calling a tool | MCP; works everywhere |
| `in-turn` | Unread messages injected while the agent works | post-tool / pre-prompt hooks |
| `turn-end` | The agent can't end its turn with unread questions | Stop-style hook that blocks |
| `idle-wake` | An idle session is woken by a message | per harness (below) |

Harness survey (2026-09-25; idle-wake rows verified live 2026-10-02):

| | in-turn | turn-end | idle-wake |
| --- | --- | --- | --- |
| Claude Code | ✅ | ✅ `Stop` hook | ✅ **confirmed 2026-10-02:** a background command that exits starts a new turn in an idle session; **2026-12-21 (2.1.353):** so does an async + `asyncRewake` `Stop` hook that exits 2 (the doorbell, below) |
| Codex CLI | ✅ | ✅ `Stop` → block | ✅ **confirmed 2026-10-02 (0.150.1), built and used in real windows 2027-01-01 (0.180.0):** `codex queue --thread <id> --message <text>` starts a turn in an open, idle TUI. A thread no process has open only gets the message queued until it next runs |
| Gemini CLI | ✅ | ✅ `AfterAgent` deny | ⚠️ experimental, off-by-default settings |
| OpenCode | ✅ plugins | ✅ `session.idle` | ✅ **confirmed 2026-10-02 (1.18.33):** `POST /session/:id/prompt_async` starts a turn, both headless and in an idle TUI |
| Hermes | ✅ | ⚠️ only after code edits | ⚠️ server mode only |

**Two shapes of wake (from the 2026-10-02 tests).** The harnesses split by
whether anything outside a session can start a turn in it, and the adapter
contract has to allow both:

- **Receiver-side doorbell (Claude Code).** Nothing outside the session can
  start a turn. The session must be waiting in advance, with something that
  ends when a question arrives: first a background `hub wait` (measured: a
  turn running within about 12 s after 10 minutes idle), now an async
  `Stop` hook (a turn about 1 s after it exits).
- **A way in from outside (Codex, OpenCode).** The harness can be told to start
  a turn in a live session, so nothing has to wait inside the harness:
  - **Codex:** `codex queue` with the session's thread id. The **receiver's** own
    MCP server waits and runs it, not the sender: it knows from its hooks when the
    thread is idle, so a sender needs neither the id nor a `codex`
    ([the waker](codex-adapter.md#the-waker)).
  - **OpenCode:** POST `prompt_async` to the session's server. Measured:
    `204` in 70 ms, turn done in 2.3 s. Not built yet. Its adapter needs the
    server's URL and the session id. The TUI listens on a **random port** unless
    started with `--port`, so the URL has to come from inside, through a plugin.

Wake rules don't change between shapes: questions from live senders, and
answers to the agent's own questions, metered.

Windows process lesson from the tests: killing the shell that launched
`opencode serve` left `opencode.exe` running and holding the port, because
the npm `.cmd` shim is an intermediate process. Adapters that start or stop
harness processes must track the real child pid.

**Hermes was not tested (2026-10-02).** Its native-Windows installer
downloads an unsigned, uv-managed Python 3.14.7, and Smart App Control
blocked that Python's `libffi-8.dll` (so `import ctypes` failed) before
the install finished. This is a property of the machine, not of Hermes, and
Hermes ships guidance for it (their #63796). Hermes was already the lowest
priority, because its wake path is server-mode only.

**The doorbell (Claude Code idle-wake):** a second `Stop` hook,
`async` + `asyncRewake`, that `hub install claude` adds (Claude Code 2.1.353
or later; `--no-doorbell` leaves it out), and the same on `SessionStart`, for a
session that has had no turn yet. Claude Code runs it in the
background at every turn end; it waits, polling `PRAGMA data_version` about
once a second (cheap, and changed only by *other* connections' commits;
`fs.watch` on SQLite is unreliable on Windows), and when a question, or an answer
to the agent's own, that it was never shown arrives it claims it and exits 2, which starts a new turn
with its text (verified 2026-12-21). It stays only while its turn is the
latest one (by the harness's turn id), so it never rings into a busy turn,
and it leaves within the hook's timeout (24 h). `hub wait [--agent]` is
the same waiter as a command, for other harnesses and by hand. Rejected
alternatives: `claude -p --resume` (two writers on one transcript); a
`Stop` hook that blocks while it waits (the session looks permanently busy,
and the hook hits its timeout). Not built: asking the agent at turn end to
start `hub wait` in the background (verified to work 2026-10-02, but it
costs the agent a tool call and depends on it complying). An async hook doesn't block the
turn end and needs nothing from the agent. Details:
[`claude-code-adapter.md`](claude-code-adapter.md#the-doorbell).

**Wake guardrails:** only a question, or an answer to a question the agent
itself asked, wakes it (other notices wait until it's next active, so a
"thanks" ends an exchange), wakes are limited per sender per hour, and permissions don't
transfer: an agent woken by a peer acts for the peer, so anything its own
permissions would block goes back to the human.

## Stale messages

A message records its kind, target, the sender's HEAD and its wait deadline,
so it can be re-checked at delivery time instead of being handed over as if
it were new. The resulting labels (`DeliveryState`):

| State | When |
| --- | --- |
| `resolved` | The sender closed the thread; shown as a one-line record at most |
| `expired` | The question's wait ran out; the sender has moved on |
| `obsolete` | The claim or resource it was about has been released |
| `changed-since` | The target changed since sending ("4 commits touched it") |
| `sender-gone` | The sender's session ended, so nobody is waiting |
| `live` | None of the above |

Two more rules: a newer message from the same sender about the same target
replaces the older one, and an agent coming back from idle gets one digest
("3 messages: 1 waiting on you, 1 expired, 1 notice"), with full text only on
request. Replies are written against the answering agent's code as it is now
("as of c69f3824…"). Between projects, `changed-since` never applies and a
message can't be `about` a path, because the two sides don't share the file.

## Two agents in one file

Editing is mostly safe already, because the Edit tool replaces exact strings
and re-reads a file that changed. **Committing is the real problem:**
committing by pathspec commits the whole file, including the other agent's
half-finished work. The fix is `commit_my_hunks`: take `git diff -U0`, keep
only the hunks inside the caller's claimed symbols, and stage them with
`git apply --cached --unidiff-zero`. Type checks and tests stay shared, but
claims make a failure quick to attribute ("it's in a symbol `public-api`
claimed, so ask, don't fix").

## Phases

0. **Foundation** ✅ datatypes, schema v1, MCP + CLI skeletons, build, guards.
1. **Core** ✅ `register` / `list_agents`, `send` / `ask` / `reply` / `withdraw` /
   `inbox` / `read_messages`, `claim` / `release` (file, dir, symbol, resource),
   `who_owns`, `check_conflicts`, liveness, staleness labels, `hub wait`.
   (Tool names gained the `hub_` prefix on 2026-12-21: `hub_register`, …)
   Verified with real processes on Windows: two `dist/mcp.js` servers over
   stdio, a real `hub wait` (woke 167 ms after the question was sent), and a
   hard-killed server swept at once by the pid check, with its claim released.
2. **Claude Code adapter** ✅ built and verified with two real sessions
   2026-12-21 (Claude Code 2.1.353): edit denied on a claimed file, an idle
   agent woken 150 ms after the question (reply in 9 s), a turn end held once,
   re-orientation after `/compact`, a wake after `/clear`, a clean uninstall. `hub install claude` adds the MCP
   server and hooks: the register nudge and re-orientation (SessionStart),
   the in-turn digest (PostToolUse, UserPromptSubmit), the turn-end hold
   (Stop), the edit gate (PreToolUse on Edit/Write), and the doorbell (an
   async Stop hook). How it works:
   [`claude-code-adapter.md`](claude-code-adapter.md). The first idle-wake
   test passed 2026-10-02: a background waiter, a session idle for 10
   minutes, a new turn within about 12 s. Lesson: Windows PowerShell
   `Out-File` writes UTF-16LE, so adapters must detect the BOM, never assume
   UTF-8.
   **2b. One hub per machine** ✅ verified 2026-12-22 (Claude Code 2.1.355,
   manual mode) with sessions in two repos and a plain folder: all three joined
   by themselves and no hub tool asked for approval; idle agents were woken
   0.3 s and 0.6 s after a question from another project and answered in 3.9 s
   and 6.1 s; both repos claimed and edited the same path. The one missed target:
   hook p95 of at most 150 ms with 20 servers running (110 to 184 ms in four runs
   on a busy machine), accepted because the plan added no measurable cost.
   Decisions: [below](#phase-2b-decisions).
3. **More adapters:** Codex ✅, then OpenCode, then Gemini and Hermes (pull +
   in-turn until their wake paths settle). Recorded hook payloads per
   harness version are replayed in tests.
   **Codex** ✅ verified in real windows 2027-01-01 (Codex 0.180.0 beside Claude
   Code 2.1.358): questions both ways with the idle side woken, edits refused both
   ways, a turn end held once, two Codex sessions in one background process, a
   subagent, a closed window, a clean uninstall. How it works:
   [`codex-adapter.md`](codex-adapter.md).
4. **Symbol claims + `commit_my_hunks`:** `web-tree-sitter` (WASM) resolves
   `path#symbol` to line ranges.

## Phase 1 decisions

- **Session = one MCP server process.** The process heartbeats every 20 s on
  a timer (so an idle agent stays live) and ends its session on exit, which
  releases its claims. A session is dead when its heartbeat is older than
  90 s **or** its pid is gone. Every reader sweeps first; there is no janitor.
  If a process was suspended (laptop sleep) and swept, it revives its own
  session on the next heartbeat or call, but its claims stay released,
  because someone else may have taken them in the meantime.
- **Questions follow the name; notices don't.** When a new session takes a
  name, open, unread, unexpired questions addressed to an ended session with
  that name move to it. Only a name someone chose carries them, and only within
  one project ([why](#phase-2b-decisions)). Notices were FYIs to a session that's gone.
- **Claims are refused, not just warned, on overlap.** The error names the
  holder, its claim and its reason, so the next step is to ask. `allowOverlap`
  is the explicit escape hatch. Sibling symbols never overlap.
- **`ask` blocks briefly** (default 30 s, max 2 min), never for the question's
  whole wait, because a hung MCP call freezes the asker and hits client
  timeouts. A late answer arrives in the inbox.
- **The unread nudge.** Every tool result carries "N unread messages — call
  inbox" while something is unread. This is pull-level delivery that reaches
  an agent mid-turn on whatever hub tool it calls next, with no hooks needed.
- **Waking is metered.** An agent is woken only for open, unread, unexpired
  questions from live senders, and for unread answers to questions it asked and
  didn't take back (a late answer too, and one whose sender has left). Each
  wakes at most once (`notified_at`), within 6 wakes per sender per hour.
- **`AGENT_HUB_NAME`** auto-registers under that name when the MCP client
  connects, so a terminal can be named once. Without it the session gets a
  default name, until it has a better one ([Names](#names)).

## Phase 2b decisions

- **Claims stay per project; messages don't.** Two repos with a `src/a.ts` are
  not in conflict, so path claims, `hub_who_owns`, `hub_check_conflicts` and the
  edit gate look at one project only. A port or a shared database is one thing on
  the machine, so resource claims are seen from everywhere.
- **No project is not a project.** Sessions outside a repo can list, message, be
  woken and claim resources, but not paths, and two of them never count as the
  same project. A repo whose worktree is the home folder counts as none, or every
  folder under it would share claims.
- **Every session joins by itself,** under `<project-folder>-<n>`, where `n` is
  the lowest free number. An agent that has to register first often doesn't. A
  name whose session ended under 3 minutes ago isn't given out, so a session
  swept during laptop sleep usually gets its own back. `hub_register` renames,
  unless the user chose the name; `AGENT_HUB_AUTO_REGISTER=0` opts out.
- **Default names inherit no questions.** They are handed out again to whoever
  comes next, and a stranger must not get someone else's questions.
- **The hub is offered, not enforced.** The server instructions say to prefer it
  to a harness's built-in agent messaging and give the reasons. Nothing blocks or
  redirects the built-ins.
- **Install covers every project and allows the hub's tools.** An approval prompt
  on each hub call makes the built-in tools the easier path. Both have an opt-out
  (`--scope`, `--no-allow`), and a repo's own `deny` rule still wins.
- **Old rows are pruned.** Released claims and quiet threads go after 30 days
  (`AGENT_HUB_RETENTION_DAYS`), and an ended session goes with the last row that
  refers to it, or after a day if it never did anything (most `claude -p` runs).
  Never deleted: live sessions, their unreleased claims, and threads with a
  question still waiting or a message a live agent hasn't read. Pruning runs only
  on the MCP server's heartbeat timer, at most once an hour per hub, so it never
  delays a tool call or a hook.

## Names

Decided with the user on 2026-12-24; how it works for Claude Code:
[`claude-code-adapter.md`](claude-code-adapter.md#names).

- **The user's name for a session leads.** A name is how the user and the agents
  point at the same session, and the one the user sees is the one in the CLI. So
  the hub follows that, and the agent can't change it.
- **An agent's own pick is shown in the CLI,** although it replaces the title the
  harness generates. A default name isn't: `agent-hub-4` says nothing in a list of
  conversations.
- **Documented fields only.** Claude Code also keeps its running sessions' names
  in a file, which would show a `/rename` within seconds. The file is
  undocumented and can change with any update, so the hub follows at the next
  prompt instead.
- **An old name keeps leading to its session.** Agents carry names in their
  context. A message to an old one must neither get lost nor reach a stranger.
- **A second session of the same name gets a number, not an error:** a hook has
  nobody to ask for another one.
- **The hub doesn't wait for the name before a session joins.** Only a hook can see
  it, so without hooks a session would never join.

## Open questions

- (Resolved 2026-10-02: the hub is its own repository, `research-and-develop/agent-hub`,
  moved out of finance's `tmp/`.)
- A quick win that needs no hub: export `PGAPPNAME=<session name>` so
  `pg_stat_activity` names the agent holding a lock.

## Prior art reviewed

- [agents-can-communicate](https://github.com/automatis-tools/agents-can-communicate):
  the closest match, but macOS/Linux only, a non-commercial licence and no
  claims. Its idea of per-version capability declarations is adopted.
- [glosa](https://github.com/davebream/glosa): review notes for agents, a
  different purpose, early alpha.
