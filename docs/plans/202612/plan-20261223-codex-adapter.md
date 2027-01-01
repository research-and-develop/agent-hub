---
type: plan
title: Codex adapter
status: complete
created: 2026-12-23
updated: 2027-01-01
scope: [adapters, codex, hooks, delivery, mcp, cli, install]
related: [plan-20261217-claude-code-adapter, plan-20261221-machine-wide-hub, claude-code-adapter, codex-adapter]
---

# Plan: Codex adapter

> ## ✅ COMPLETE (2027-01-01, branch `master`)
> All phases done; V1 passed with the user in real windows (Codex 0.180.0 beside Claude Code 2.1.358). How it works
> now is in [`codex-adapter.md`](../../codex-adapter.md); this file keeps the decisions and the evidence. Reviewed
> three times before coding. The mechanism was proven first on the real Codex 0.179.0 with a scratch config and a fake
> model (see [Evidence](#evidence)).

- **Created:** 2026-12 · **design.md phase:** 3
- **Goal:** `hub install codex` makes every Codex session on the machine a full
  hub member: it joins by itself, sees messages while it works, is held once at a
  turn end while a question waits, is refused edits to files another agent
  claimed, and is woken when idle.
- **Why:** the first harness that is not Claude Code, so it also proves that the
  adapter contract isn't Claude-shaped.
- **Behavioural contract:** Claude Code behaviour and hook output stay byte for
  byte the same. Hooks fail open. No schema migration for Codex (005 came with
  `hub status`, not with this plan). No runtime dependency.
  Our server keeps refusing `server/discover` (C1).
- **Minimum version:** 0.179.0, where everything below was seen; 0.180.0 gave the same answers to every probe
  question (2026-12-24). An older
  Codex keeps today's behaviour: hub tools, level `pull`, no hooks.

## Decisions (confirmed with user, 2026-12-23)

1. **Hooks run through the hub's MCP server** (Codex's `mcp_tool` hooks), not
   through `dist/hook.js`.
2. **Idle wake is on by default** through `codex queue`; `--no-doorbell` leaves it
   out. The queued text says it is from agent-hub and not the user, and never
   carries another agent's words.
3. **The 60 s after a window closes are accepted** (E25): a wake may then start a turn
   nobody sees. Accepted too: the same for a session left with `/new` or `/clear` (E25, E42),
   while the user works in the next one. No rule in the code; the reference doc says so. Such
   a turn may wait longer when it needs an approval (E29), also accepted.

Carried over from the Claude Code adapter, told to the user, no objection: user
scope, hub tools run without a prompt (`--no-allow` leaves that out), subagents
are not separate agents.

## Evidence

"Probe": run 2026-12-23 on Windows with the real `codex.exe`, an isolated
`CODEX_HOME`, a fake Responses API on localhost and a logging MCP server. "Source":
read in `openai/codex` at `rust-v0.179.0`.

| # | Fact | How known |
| --- | --- | --- |
| E1 | `mcp_tool` hooks fire for `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`. Added context reaches the model, a denied patch is not applied, a held Stop continues the turn, and empty content means "no output" | probe, 0.179.0 and 0.150.1 |
| E2 | A tool with `_meta.ui.visibility: ["app"]` is hidden from the model but callable by hooks, with no approval prompt. Listing it in `disabled_tools` blocks the hook too, silently | probe |
| E3 | Hook calls carry `_meta.threadId`. Model calls also carry `_meta.callId` and (0.179.0) `_meta.sessionId` | probe |
| E4 | One MCP server process per thread that uses it, its cwd the thread's cwd, even when several threads live in one Codex process. Connections are shared only with a server that accepts protocol 2026-07-28 | probe + source (`connection_pool.rs`) |
| E5 | When Codex has our tool list cached, the server starts only at the first tool or hook call | probe (second thread) |
| E6 | TUI sessions can live in one shared background process (`daemon_auto_start`, on by default), so the parent pid does not identify a session | source |
| E7 | The server gets a short, fixed list of environment variables. Others arrive only if named in `env_vars` | probe |
| E8 | An archived thread's server is killed without its stdin closing; the pid is gone within 3 s | probe |
| E9 | `codex queue --thread <id>` started a turn in an idle thread 7.0 and 8.2 s after the command, which itself took 0.11 to 0.15 s. Codex looks at its queue every 10 s, and only starts a queued message when the thread is idle, never after an interrupt | probe (app-server) + source (`ext/queue`) |
| E10 | A queued message reaches the model as a plain **user** message; hook context arrives as a **developer** message | probe |
| E11 | A hook the user has not approved is skipped without any message in `codex exec` | probe |
| E12 | Approval is stored per hook under `<file>:<event>:<group index>:<handler index>` with a hash of its definition. Moving or changing an entry voids it | source (`hook_key`, `hook_hash`) |
| E13 | A hook input placeholder (`${turn_id}`) that is missing from the event fails that hook. The default failure policy is to continue | source |
| E14 | For patches, `tool_name` is `apply_patch` and `tool_input` is `{command: <patch text>}`; one patch can touch many files | probe + source |
| E15 | In a subagent, the hook payload's `session_id` is the root's and `_meta.threadId` is the subagent's own | source |
| E16 | `config/batchWrite` on `codex app-server` edits `config.toml` and keeps comments. `codex mcp add` drops every extra key of our entry. `codex mcp remove` removes only our entry | probe |
| E17 | `hooks/list` on `codex app-server` reports each hook's trust status | probe |
| E18 | An MCP tool call times out after 60 s by default; `hub_ask` may block for 120 s | docs + `inputs.ts` |
| E19 | In hook payloads our tools are `mcp__agent_hub__<tool>`: Codex turns `-` into `_` | probe |
| E20 | One handler type Codex doesn't know makes it drop the whole `hooks.json`, the user's own hooks included | probe |
| E21 | A hook's timeout covers starting the server and the call. A late answer is discarded, but our handler still runs to its end | source (`hook_mcp_executor.rs`) |
| E22 | Hooks in both `hooks.json` and `[hooks]` of `config.toml` work, with a warning at every start | source (`discovery.rs`) |
| E23 | Codex thread ids are UUIDs (v7) that `SessionId` accepts; `codex_hook` is not caught by the `hub_` name guard | probe + `ids.ts`, `tool-names.test.ts` |
| E24 | With a real window on the shared process, `codex queue` started a turn 0.19 to 0.25 s after the command (E9's 7 to 8 s was without it) | TUI, 0.179.0 |
| E25 | A thread is unloaded, and its server killed, 60 s after the last window left it or its last turn ended, whichever is later. **Within those 60 s a queued message starts a turn nobody sees**, and that turn starts the 60 s again. The shared process itself stays | TUI: closed with X, `/quit` and Ctrl+C, each time a wake 5 s later ran; servers gone after 59.9 s, 65.7 s and 65.5 s |
| E26 | A message queued to an unloaded thread reports success and does nothing. It stays queued and ran 58 ms after the thread was next resumed | TUI + app-server |
| E27 | `SessionStart` fires at the first prompt, not when the window opens. Its `source` is `startup` for a new window and for `/new`, `clear` for `/clear`, `fork` for `/side`, `resume` for a resume; each but the last has a new thread id | TUI + app-server |
| E28 | Unapproved hooks bring up a review at start by itself, with "Trust all and continue" and "Continue without trusting (hooks won't run)" | TUI (user), wording from `codex.exe` |
| E29 | A turn that waits for an approval is not unloaded: still there 90 s after its window closed. Resuming the thread shows the request | TUI + app-server |
| E30 | Refusing an approval interrupts the turn, and `Stop` does not fire | TUI |
| E31 | A queued message looks exactly like one the user typed: same box, same mark | TUI (screenshot) |
| E32 | A subagent sends only `PreToolUse` and `PostToolUse`: no `SessionStart`, `UserPromptSubmit` or `Stop`. Its model calls carry the root's `_meta.sessionId` and its own `threadId`; its hook calls carry the root's `session_id`. Seen with `gpt-6-sol`, whose default tools include subagents, and with `gpt-5.5` and `multi_agent_v2` on | F0 script |
| E33 | After a compaction `SessionStart` comes with the next prompt, not before: `source` is `compact`, same thread, same server. Resuming a thread that is still loaded: none at all | F0 script |
| E34 | Archive, unarchive and resume at once: the old server was gone 0.14 to 0.2 s before the new one started | F0 script, 4 runs |
| E35 | `Stop` does not fire after an interrupt or after a turn that failed (model errors 400 and 500) | F0 script |
| E36 | When *another* Stop hook holds the turn, ours runs in parallel and its answer (none) changes nothing. No `UserPromptSubmit` follows: the next call of ours is the next tool call, or the `Stop` with `stop_hook_active` true. The turn id stays the same | F0 script |
| E37 | In a shared process, a server started for the second window gets the **first** window's environment | F0 script, two hidden windows |
| E38 | The PostToolUse round trip added nothing measurable: medians -15 to +7 ms on calls of about 90 to 120 ms (75 per side and run, alternating), so it is below the noise. Our server answered at once, so the hub's own work comes on top | F0 script, 4 runs |
| E39 | When a hook times out Codex goes on at once and sends `notifications/cancelled` with the call's request id. The late answer never reaches the model, and the server keeps running | F0 script |
| E40 | A queued message fires `UserPromptSubmit` with a new turn id, like a typed one | F0 script (`wake`), TUI |
| E41 | A message queued after an interrupt, or during a turn that is then interrupted, does not start (13 s watched). It ran within 0.1 s after the next normal turn ended | F0 script (`wake`) |
| E42 | A thread its only client has left runs a queued message like any idle one (9.5 s without the shared process) | F0 script (`wake`) |
| E43 | Codex has thread names, but a hook neither gets nor sets one: no field of any hook's input or answer holds it, nor does `_meta`. `thread/name/set` and `thread/read` on `codex app-server` work from another process too (100 ms to start one), and a name is in `$CODEX_HOME/session_index.jsonl` about 20 ms after it is set. A fork takes its parent's name. **The TUI saves the titles it generates in the same place**, and nothing marks them | F0 script (`names`) + source (`hooks/schema/generated/`, `tui/src/app/thread_title.rs`) |
| E44 | Codex refuses a whole hook answer over one field it doesn't know | source (`output_parser.rs`) |
| E45 | The reason of a held `Stop` reaches the model as a **user** message | F0 script (`hub`) |
| E46 | 0.179.0 also has the hook events `Interrupt` and `SessionEnd` (and `SubagentStop`); see E49 | source |
| E47 | Codex also sends `PreToolUse` with `apply_patch` for a patch inside a shell command (`cd sub && apply_patch <<'EOF'`), and its `cwd` is then the folder after the `cd`. Refusing it stops the command | F0 script (`hub`, 0.180.0) + source (`core/src/tools/handlers/apply_patch.rs`) |
| E48 | A patch may name an environment (`*** Environment ID:`); `local` is reserved for this machine. For another one `cwd` is still a folder here. `tool_target_is_remote` doesn't help: an MCP hook always gets true | source (`apply-patch/src/`, `exec-server/src/environment.rs`, `hooks/schema/generated/`) |
| E49 | `Interrupt` reaches an MCP hook after an interrupted turn, but Codex starts no queued message then anyway (E41). `SessionEnd` never did when a thread was archived or Codex killed; the server was gone 16 ms after archiving | F0 script (`otherEvents`, 0.180.0) |
| E50 | `config/batchWrite` takes one edit per key: comments, the entry's other keys and its `env` stay. A null value removes a key, or the whole entry; writing what is there already changes no byte. `expectedVersion` from `config/read` (`layers[].version`) refuses a file that changed since. A home folder that doesn't exist makes `app-server` exit | asked of 0.180.0, 2027-01-01 |
| E51 | In the shared process a bare `node` is found on the PATH of the window that started it: with Node 24 first in window A's PATH and 26 in B's, both servers ran 24 | two hidden windows, 0.180.0 |
| E52 | An empty group keeps its place: the group after it is still `stop:1:0`. A `hooks.json` Codex can't parse, and hooks in both files, come back as `warnings` of `hooks/list` | asked of 0.180.0 |

## Key contracts

- **C1. Never accept MCP 2026-07-28 for Codex** without redesigning this: Codex
  would then run several sessions through one process (E4), and "one process, one
  session" breaks silently. F2 adds a test that names this reason.
- **C2. The hub session id is the root thread's id** (E15, E23). A process whose
  `_meta.threadId` equals the root id (a hook's `session_id`, a model call's
  `_meta.sessionId`) **owns** the row. Any other process is a subagent's (E32): it
  **borrows** the root's row, so its tools and its edit gate act as the main agent,
  as in Claude Code. A borrower never registers, renames, revives, heartbeats,
  waits or ends the session, and its other hooks answer with nothing. It checks on
  every call that the root looks live by the sweep's rule (pid and heartbeat, not just
  `ended_at`), and its own sweep doesn't spare the borrowed row. No live root: its
  tools say the main agent isn't registered, and its gate acts as an unregistered caller.
- **C3. One owner per row, by pid; the newest call from the root thread wins.** Such a
  call takes the row over, from a dead process or a live one. Heartbeat, revive, waker
  and `stop()` act only while the row's pid is their own.
- **C4. The hook tool never returns `isError`** and adds no unread nudge. "Nothing to
  say" is an empty content list, never the text `null`. It refuses a call that has
  `_meta.callId` (a model call).
- **C5. Peer text is data.** Hook text arrives with developer authority (E10), so
  every subject goes through the same framing as in the Claude adapter. The queued
  wake text holds only our words, agent names and tool names.
- **C6. Hook definitions are frozen once released** (E12): changing one makes every
  user approve again. Behaviour changes happen in the server, not in `hooks.json`.
- **C7. A hook call never delivers late or blocks the server.** It works on a hook
  context (500 ms busy timeout, no git process), and commits no cursor once it is
  cancelled or 5 s old. A process's first call counts from the process's start if it
  arrives within 10 s of it (the hook timeout), because Codex's clock then does too (E21);
  a later first call counts from its arrival: a server can start long before the first
  prompt (E27). The cancel is a `notifications/cancelled` with the
  call's request id (E39).

---

## Status legend

- `[ ]` not started
- `[/]` in progress (agent name + date in the task's Notes)
- `[x]` done: Acceptance met and `npm run ts-check` + `npm test` green
- `[!]` blocked (explain in Notes; name the blocking task id)

## Status dashboard

| Phase | Title | Tasks | State |
| ---: | --- | :---: | --- |
| 0 | Foundations | F0–F3 | `[x]` |
| 1 | Delivery and gate | H1–H3 | `[x]` |
| 2 | Install | I1 | `[x]` |
| 3 | Live check, docs | V1, D1 | `[x]` |

## How to use this plan (for agents)

Follow `AGENTS.md` and the docs its table names.

- F0 and F1 may run in parallel; F2 follows F1. F0's answers can change H1 to H3, so
  H1 waits for all three.
- F3 needs the user and blocks only H3 and V1.
- After H1: H2, H3 and I1 may run in parallel; H1 leaves a stub for each file they fill.
- V1 needs the user: approving hooks and watching a real TUI can't be scripted.

## Target architecture

```
Codex thread ──(own stdio MCP server process: dist/mcp.js)
   ├─ model calls  → hub_* tools (unchanged)
   └─ hook calls   → codex_hook {event, …}   listed only to Codex, hidden from the model
                       └─ src/adapters/codex/dispatch → one JSON object as text, or no content
   idle (after an allowed Stop) → waker in the same process → `codex queue --thread <own id>`
```

- **Joining.** Codex sessions don't register at `initialized`, because a subagent's
  server looks the same at that moment. The first call decides owner or borrower
  (C2): normally the SessionStart hook, else whatever comes first, so a server restarted
  in the middle of a thread rejoins too. **Accepted limit:** a session whose hooks aren't
  approved and that never calls a hub tool can't be seen or messaged. Neither can a window
  that is open but has had no prompt yet (E27).
- **The hook tool is not a `defineTool` tool** (C4) and not in `TOOLS`: it is its own
  small type in `src/mcp/`, and `AGENTS.md` names the exception.
- **`harness_pid` stays NULL** for Codex (E6). Codex's `turn_id` goes into `turn_id`.
- **Hook entries** in `$CODEX_HOME/hooks.json`, one group each, type `mcp_tool`,
  server `agent-hub`, tool `codex_hook`, timeout 10 s:

  | Event | Matcher | Input besides `event`, `cwd`, `session_id` |
  | --- | --- | --- |
  | `SessionStart` | | `source` |
  | `UserPromptSubmit` | | `turn_id` |
  | `PreToolUse` | `apply_patch` | `turn_id`, `tool_name`, `tool_input` |
  | `PostToolUse` | `*` | `turn_id`, `tool_name` |
  | `Stop` | | `turn_id`, `stop_hook_active` |

- **MCP entry** `[mcp_servers.agent-hub]`, the keys that are ours: `command`, the Node chosen as for
  Claude Code ([Which Node](../../claude-code-adapter.md#which-node)); `args`
  (`mcp.js`, plus `--no-wake` for `--no-doorbell`); `tool_timeout_sec = 150` (E18);
  `env_vars` with `CODEX_HOME`, `CODEX_SQLITE_HOME`, `AGENT_HUB_DB`,
  `AGENT_HUB_LOG_LEVEL`, `AGENT_HUB_AUTO_REGISTER`, `AGENT_HUB_RETENTION_DAYS` (E7);
  and, unless `--no-allow`, `default_tools_approval_mode = "approve"`.
  `AGENT_HUB_NAME` is left out: in the shared process every session would get the same one (E37).
  The other hub variables also come from whichever window started the shared process: a
  change needs `codex app-server daemon restart`, and the docs say so (D1).

---

## Phase 0 — Foundations

### `[x]` F0 — Repeatable probe, and the questions a script can answer
- **Depends on:** —
- **Files:** `scripts/probe-codex/` (new: fake model, driver, README),
  `src/adapters/codex/fixtures/<version>/`
- **Steps:** turn the 2026-12-23 probe into a script that runs the installed Codex
  with an isolated `CODEX_HOME` and `AGENT_HUB_DB`, never the user's. Resolve
  `codex` the way a shell does: an npm update left an old 0.150.1 `codex.exe` beside
  the real one. Record each hook call's arguments and `_meta` as fixtures. Answer:
  1. Subagent: its own server process? Do its patches reach `PreToolUse`? Do C2's ids hold?
  2. `resume`, `fork` and compaction over the app-server: which `source`, which thread
     id, and is the old server gone before the new one starts?
  3. After an interrupt, or a turn that ends in an error: does `Stop` fire? (Not after a
     refused approval, E30.)
  4. A `Stop` continued by *another* hook: which hook calls follow, and when?
  5. Whose environment do `env_vars` come from, with two clients on one shared process?
  6. Time added per tool call by the PostToolUse hook, against no hook (alternating
     runs, median and p95).
  7. When a hook times out, does Codex send `notifications/cancelled`?
- **Acceptance:** real payloads for the five events are committed, plus a subagent's;
  every question has an answer with its evidence in Notes; tasks that an answer
  changes are updated and re-attacked before coding.
- **Notes:** done 2026-12-23 on 0.179.0. `node scripts/probe-codex/index.ts` asks everything in
  about half a minute. The recorded payloads include the handshake and model calls, for F2.
  1. Yes; yes; C2 holds (E32).
  2. E33, E34; a fork has a new id and server, `source` `fork`.
  3. No, in every case tried (E30, E35).
  4. E36.
  5. The window that started the shared process (E37).
  6. Below what the probe can measure (E38); H1 measures the real handler.
  7. Yes (E39).
  - The recorded calls are what Codex sent, except that the temp folder reads `C:\work\repo`.
  - Off in the probe: plugins and apps. Codex otherwise clones its plugin list from GitHub at
    every start with a new home.
  - 0.180.0 was already tagged on 2026-12-23. Before the version check is raised, run the script on it.

### `[x]` F1 — Share what isn't Claude-specific
- **Depends on:** —
- **Files:** `src/adapters/shared/` (new: `framing.ts`, `digest.ts`, `hold.ts`,
  `gate.ts`, `orient.ts`, `hookContext.ts` from `src/hook/context.ts`,
  `findOnPath.ts` from `src/cli/install/claudeCli.ts`, `version.ts` from
  `claude/capabilities.ts`), `src/hook/{context,index}.ts`,
  `src/cli/install/{claudeCli,doorbellGate}.ts`, `src/adapters/claude/{output,capabilities}.ts`,
  `src/adapters/claude/events/{inTurn,stop,editGate,sessionStart,doorbell}.ts`, tests that
  import the moved names, `src/adapters/README.md`
- **Steps:** move the text builders, the plan and commit pairs, the per-file gate
  decision and the registered agent's orientation text. Each takes a context and
  ids, never a Claude payload. Claude's handlers keep reading payloads and building
  Claude's JSON. A move, not a rewrite.
- **Acceptance:** Claude tests change only in import paths, no fixture or expected
  output changes; `adapters/shared` imports only core.
- **Notes:** done 2026-12-23. `shared/gate.ts` returns a decision per file (`decideEdit`), so H2
  can check many files before it words one answer. Two parts of the orientation stay with Claude: how a session
  with no row will join, and the schema warning. A guard keeps `shared/` free of any harness's code. 77 test files green; test
  files changed in import lines only.

### `[x]` F2 — The server learns about callers
- **Depends on:** F1
- **Files:** `src/mcp/protocol/{messages,server}.ts` (+tests), `src/mcp/{server,defineTool,runtime,testClient}.ts`
  (+tests), `src/mcp/codexHook.ts` (new, a stub that returns no content),
  `src/adapters/codex/capabilities.ts` (new: the 0.179.0 check),
  `src/core/{session,context}.ts`, `src/core/agents/{register,heartbeat,liveness}.ts` (+tests), `AGENTS.md`
- **Steps:**
  - Parse `_meta` leniently (`threadId`, `sessionId`, `callId`) and pass it to a
    tool's `call`, with a signal that says when the call was cancelled. An unreadable
    `_meta` is dropped, never a failed call. For a Codex client, a call without a usable
    `threadId` never joins by itself (`requireSession` would, and a subagent would become an
    agent of its own): it answers `NOT_REGISTERED`.
  - Let the tool list depend on the client; a listing may carry `_meta`. The hook
    tool is listed and callable only for Codex from 0.179.0.
  - For those clients skip registering at `initialized`, then own or borrow (C2).
    `registerSession` accepts a preset id: without a row it inserts one, else it takes
    the row over (C3), keeping kind, task, name and whether the name was chosen. If the
    name was taken meanwhile, it gets a default one.
  - C3 in `heartbeat`, in revive and in the runtime's `stop()`.
- **Acceptance:** tests: Claude Code, unknown clients and Codex below 0.179.0 see
  today's exact list and register as today; two Codex threads give two rows; a
  subagent gives none, and its `hub_claim` is the root's claim; `hub_register` in a
  subagent is refused, and so is its `hub_claim` when the root's process is dead but not
  yet swept; a resumed thread keeps its name, task and chosen-name flag; with two live
  processes on one thread the last caller holds the row, the other doesn't touch it, and
  its exit leaves the row alive; a Codex call without `threadId` creates no row; a cancelled call sees its signal; a model call to `codex_hook` is refused;
  `server/discover` still answers -32601, with C1's reason in the test.
- **Notes:** done 2026-12-23. Tests: `src/mcp/codexCallers.test.ts`, on F0's recorded calls. For H1:
  - `enterThread` (`core/session.ts`) decides owner or borrower from `{thread, root}` and lets an
    owner join; a hook call gives it `_meta.threadId` and the payload's `session_id`. A model call
    that names no root (`_meta.sessionId`) is treated as unknown, like one without a thread.
  - A process keeps the thread of its first such call. A call from another thread is refused:
    if Codex ever shares a process between threads (C1), that shows as an error, not as mixed sessions.
  - Taking a row over is `requireSession`'s job, so only a call does it, never the heartbeat.
  - Also run once with the real Codex 0.179.0 and a scratch hub (temporary script): root, subagent
    and second thread gave two agents, the subagent's claim was the root's, and its
    `hub_register` was refused.

### `[x]` F3 — Questions only a real TUI can answer (with the user)
- **Depends on:** F0
- **Files:** this plan's Notes only
- **Steps:** with F0's logging server in an isolated `CODEX_HOME`, the user watches:
  1. Closing the TUI while the shared process runs: how long do the thread and our
     server live, and does a queued message start a turn nobody sees?
  2. `/clear`, `/new` and `/side`: is the old thread kept, and does it stay wakeable? Is
     a side conversation told apart from a fork?
  3. What does the TUI show for each hook, and what are the exact steps to approve one?
- **Acceptance:** each answered in Notes. If a session nobody watches can be woken, H3
  gets a rule that prevents it (or wake for the shared process is dropped), attacked
  and agreed with the user before H3 starts.
- **Notes:** run with the user on 2026-12-23, before F0, on the first probe's server and a
  scratch home. Codex 0.179.0, one window, closed with its X.
  1. *Closing the window:* yes, a wake can start a turn nobody sees, for 60 s (E25). Codex's
     interface shows no way to ask whether anyone is watching a thread. Waiting before the wake
     doesn't help: the window may close during the wait.
  2. *`/new`, `/clear`, `/side`:* the thread left by `/new` or `/clear` is unloaded and stops being
     wakeable (E25, E26), after the same 60 s as a closed window. Tried 66 s after `/new` only;
     that it is wakeable before follows from E42. `/side` keeps its parent loaded and wakeable, and is wakeable itself.
     To a hook a side conversation looks like a fork (E27), so it joins as its own agent.
  3. *Approving:* E28. The user noticed nothing on screen when hooks ran. A wake looks typed
     by the user (E31).
  - A second run covered `/quit`, Ctrl+C (both like the X) and an approval nobody sees: it
    was still waiting after 90 s, and showed when the session was reopened (E29).
  - **Agreed with the user:** the 60 s are accepted (decision 3), so H3 needs no extra rule.

## Phase 1 — Delivery and gate

### `[x]` H1 — Dispatch, orientation, digest, hold
- **Depends on:** F0, F1, F2
- **Files:** `src/adapters/codex/{payloads,dispatch,output,capabilities}.ts` (+tests),
  `src/adapters/codex/codexCli.ts` (+test: find and run `codex`, for H3 and I1),
  `src/adapters/codex/events/{sessionStart,inTurn,stop}.ts` (+tests), stubs
  `events/editGate.ts` and `waker.ts`, `src/mcp/codexHook.ts` (+test)
- **Steps:** decode the arguments with a schema per event, own or borrow, record that
  hooks run (a failure there never skips the event), then hand over under C7.
  Whichever call comes first registers before anything else, so SessionStart always knows
  the agent's name; only that step uses the server's own context, which may create or
  migrate the file and ask git for the worktree. The digest
  skips results of our own tools (E19). The hold follows the Claude rules,
  `stop_hook_active` included. Every call of the root that has a `turn_id`, `Stop` included,
  records the turn (`noteTurn`) before the waker hears of it: the slot is refused to an older
  turn. Past C7's deadline the orientation is asked for without a `source`, so it doesn't
  rewind a cursor. Every call also tells the waker "busy" or "turn
  allowed to end". Capability: `turn-end` from 0.179.0.
  **Open, to ask the real Codex first:** does it share a thread's name (hook payload,
  `_meta`, app-server), and can a hook set one? No recorded call has it. If it does, that
  name goes to `syncTitle` (`core/agents/title.ts`), as for Claude Code
  ([Names](../../claude-code-adapter.md#names)). If not, a session keeps its default name or
  its agent's pick.
- **Acceptance:** each of the five fixtures has a hand-written, non-empty expected
  output for a hub with something to say, and an empty one for a quiet hub; a
  subagent's fixture gives nothing; a peer subject with markup comes out framed; an
  unread message adds no second block; `turn_id` and `hook_seen_at` are written; a
  throw, a bad payload, a locked DB and a newer schema all give empty content within
  2 s; a call past its deadline or cancelled moves no cursor, a slow server start
  included; in a fresh process `Stop` or `PostToolUse` as the first call joins the
  session, with the repo's root as its worktree even from a subfolder; a first call minutes
  after the process started still delivers. Launcher table tests: on Windows a `.exe`
  directly, or the native `codex.exe` behind npm's `.cmd` shim, never one an old update left
  behind; elsewhere the file on PATH.
- **Notes:** done 2026-12-24. Tests: `src/mcp/codexHook.test.ts` (F0's calls through the MCP server; the expected
  answers are beside the fixtures), `codexCli.test.ts`, `codex.test.ts`. 23 of 24 deliberate faults were caught
  at first; the test for the last one was added.
  - **Thread names: not followed** (E43). A name could be read, but not told from a title Codex made up, and for
    Claude Code a generated title doesn't count as a name either. So a Codex session keeps its default name or its
    agent's pick. Look again if a later version marks generated titles.
  - With the real Codex 0.179.0 and the hub's own server (`node scripts/probe-codex/index.ts --only hub`): the
    orientation and digests from a prompt and from a tool call reached the model, and a turn end was held once.
  - Cost of a call with nothing to say, over stdio: 1.0 ms median, 1.4 ms p95 (300 calls, i7-12800H); the first call of
    a turn, which writes, 15 ms.
  - On a locked hub a call waits twice at most, 1.3 s in all: once for its records, once for its answer. The first
    call of a process waits once, to join.
  - A quiet hub still answers `SessionStart`: who the agent is and that nothing waits, as for Claude Code.
  - **For H2:** `events/editGate.ts` is called for the root and for a subagent, with `me` as whose claims don't block.
    `pre-tool-use.apply-patch.expected.json` and the subagent's expect no answer until then.
  - **For H3:** `waker.ts` has the interface and `createHubServer` takes the waker. It hears every hook call of the
    root (never a subagent's) and every model call of its process. `turnEnded` comes after the turn is recorded, also
    when the Stop handler failed. `runCodex` tells a timeout from an exit and never rejects.
    **Before I1 freezes the entries (C6)**, decide whether the waker needs `SessionEnd` or `Interrupt` (E46).

### `[x]` H2 — Edit gate for patches
- **Depends on:** H1
- **Files:** `src/adapters/codex/patchPaths.ts` (+test),
  `src/adapters/codex/events/editGate.ts` (+test), `src/adapters/shared/gate.ts`
- **Steps:** read the paths from `*** Add File:`, `*** Update File:`,
  `*** Delete File:` and `*** Move to:` lines outside hunk bodies, relative to the
  payload's `cwd`. Check each distinct file with the shared decision. Any denied file
  denies the whole patch (Codex applies it as one). The text names up to 3 denied
  files, then "+N more"; with none denied, notes are joined the same way. Text that
  doesn't parse as a patch: no output.
- **Acceptance:** table tests: many files; a move onto a claimed file; a hunk line
  that looks like a marker (`+*** Add File: x`); CRLF; absolute and `\\?\` paths; a patch
  outside any repo; **a subagent patching a file its root claimed is allowed, one
  another agent claimed is denied**; 1,000 files in one folder within 2 s; the text
  stays within the existing limit. Claude's gate output is unchanged.
- **Notes:** done 2026-12-29. Best-effort, like Claude's: of the edits made by shell commands, only a patch passes
  here (E47). Tests: `patchPaths.test.ts` (the patch text), `src/mcp/codexEditGate.test.ts` (the gate through the MCP
  server, in real folders). They caught 27 of 27 deliberate faults.
  - With the real Codex 0.180.0 (`node scripts/probe-codex/index.ts --only hub`): a patch of a free and a claimed
    file wrote neither, and so did one after a `cd` in a shell command; the model got the reason both times.
  - A patch that names one path gets the words of a single edit. One with several says that nothing was applied.
  - A patch for another environment isn't checked (E48): its files aren't on this machine.
  - `decideEdits` reads the claims once per patch: 1,000 files took 1.8 s with 200 claims around before that.
  - **For I1:** the `PreToolUse` input planned above is enough.

### `[x]` H3 — Idle wake
- **Depends on:** H1, F3
- **Files:** `src/adapters/codex/waker.ts` (+test),
  `src/adapters/codex/capabilities.ts`, `src/mcp/index.ts`, `src/core/messages/doorbellWake.ts`
  (+test), `scripts/probe-codex/`
- **Steps:**
  - One waker per process, never in a borrower, off with `--no-wake`. An allowed `Stop`
    starts a new generation after a 1.5 s settle delay; any other call of the thread
    ends the current one. Only the current generation may take, refresh or claim
    the slot, since they all share one pid. **Whatever ends a generation (a call, a claim,
    giving up) also leaves the slot and calls `refreshDelivery`**: with no `Stop` to follow,
    others would go on reading `idle-wake`. No time limit while the thread lives. No `Stop`, no waiting: after an interrupt or a failed turn the session can't be
    woken until its next normal turn end (E35, accepted). If another hook holds our allowed
    `Stop`, the waker may take a thinking session for an idle one (E36). A wake sent then is
    delayed, not lost: Codex starts it when the turn ends, or, if that turn is interrupted,
    after the next normal one (E41). Until then that question holds no `Stop` (accepted).
  - It reuses the slot, plan and claim of `agents/waiter.ts` and
    `messages/doorbellWake.ts`, so it wakes for what Claude Code's doorbell wakes for:
    questions, and answers to questions the agent asked (since 2026-12-23). A session that has
    had no turn can't be woken: its thread id is unknown until its first call. It never rejects and never throws into the server.
  - On a claim, run `codex queue --thread <own thread id> --message <text>` once, with a
    30 s limit, no shell, hidden window and piped output (stdout is the protocol).
    The launcher is H1's.
  - Non-zero exit: give the claim back (`notified_at`, and `stop_held_upto` if nobody
    moved it since), whether or not the generation is still current. The claim also gave up
    the slot, so a generation that is still current takes it again (`takeWaiterSlot`), then
    tries at the next check, three times at most. A timeout
    may have queued the message, so its claim stays spent. After three failures, or
    with no `codex`: stop waking for this session and drop the level to `turn-end`.
  - The text opens with `[agent-hub] Automatic message, not from the user`: nothing else on
    screen tells it apart from typing (E31). It is one line, and says it may be outdated if the questions were already
    answered. Capability: `idle-wake` from 0.179.0.
- **Acceptance:** tests with a fake clock and a fake runner: one wake per question, and
  per answer to its own question; none for other notices, expired questions, gone senders or over the hourly limit; two
  questions give one command; Stop, call, Stop leaves exactly one live generation
  holding the slot; a turn starting between plan and claim cancels it; F0's event
  sequences for an interrupt and a failed turn give no command; one for a foreign Stop
  hook gives at most one, and a call of the thread before it cancels it; a failed
  command leaves the question wakeable; a throwing DB and a failing spawn leave the
  server answering; the arguments hold no peer text and
  the text starts with the fixed opening; `--no-wake` never waits and stays
  at `turn-end`. Stop, prompt, then no `Stop` leaves
  the slot empty and the level at `turn-end`, and so does a wake; a command that fails twice
  and then works gives one wake; two wakes in a row where `Stop` is the woken turn's only call
  after its prompt. F0's `wake` question passes with the real text.
- **Notes:** done 2026-12-29. Tests: `src/mcp/codexWaker.test.ts` (hook calls through the MCP server, a stepped clock, a
  recorded `codex queue`), `core/messages/doorbellWake.test.ts` (giving a claim back). 26 of 26 deliberate faults caught;
  21 of 28 at first, which added tests and removed two needless rules from the code.
  - With the real Codex 0.180.0 and the hub's own server (`--only hub`, `--only hubNoWake`): an idle session started a
    turn 3.9 and 4.4 s after a question and got the question's own words from its prompt hook. With `--no-wake` none started
    in 13 s, and the sender was told so. This was the app-server, not a window with the shared process (V1).
  - **`Interrupt` and `SessionEnd` aren't needed** (E49), so the five hook entries stand as planned (C6).
  - After a failed command the next try waits 10 s, not one check: three tries in 3 s would all meet the same trouble.
  - A timeout counts as a failure too, but the session goes on waiting for newer messages.
  - No `codex` on PATH: that turn end waits for nothing. It is looked for again at the next one.
  - Questions the woken turn's prompt has shown don't wake again, also when their command failed.
  - **For I1:** `--no-doorbell` writes `--no-wake` after `mcp.js` in `args`; `wakerFor` reads it.

## Phase 2 — Install

### `[x]` I1 — `hub install codex` / `hub uninstall codex`
- **Depends on:** H1
- **Files:** `src/adapters/codex/install.ts` (+test), `src/cli/install/codex/`
  (new: `appServer.ts`, `run.ts`, tests), `src/cli/commands/{install,agents,status}.ts` (+tests),
  `src/core/agents/list.ts` (+test), `src/cli/install/{deps,chooseNode}.ts` (+test), `src/cli/main.ts`
- **Steps:**
  - User scope only; another `--scope` is refused with the reason. `$CODEX_HOME`, else
    `~/.codex`.
  - Version from `codex --version`. Below 0.179.0 or unreadable: MCP server only, say
    why, and remove hook entries of ours that are already there (E20).
  - **Which Node:** the same rule and the same `--node` as `hub install claude`, through `chooseNode`.
    Its texts name Claude Code and `hub install claude`: give it the agent. A launcher is refused
    here too, to keep one rule, although nothing for Codex reads the parent pid (E6).
    Not known yet: whose PATH finds a bare `node` when the shared process (E6) starts the
    server. Ask the real Codex, and say it in the note that `--node node` prints.
  - Order: parse `hooks.json` (refuse what can't be edited safely); print the plan
    (`--dry-run` stops); write the MCP keys that are ours with `config/batchWrite`
    through a short-lived `codex app-server`, leaving the entry's other keys alone;
    write `hooks.json` with the existing temp file, rename and changed-since-read
    check; if that fails, restore the earlier MCP keys. No `codex` or a failed first
    write: change nothing, print the block to paste.
  - **Positions** (E12). An entry of ours is replaced where it is; a new one goes
    last. Uninstall leaves an empty group in place when groups of the user's
    follow it, and removes it otherwise. An unchanged entry is not rewritten.
    Uninstall also runs `codex mcp remove agent-hub`.
  - **Name what could go wrong:** another MCP entry that runs our `mcp.js` (each session
    would join twice); `enabled = false` or a tool filter on ours (it blocks the hooks,
    E2); hooks also in `config.toml` (E22); other Codex apps that share this home and
    may be older (E20).
  - Afterwards read `hooks/list` and report which of ours still need approval, with
    the steps
    of E28. **Never write a trust hash and never suggest
    `--dangerously-bypass-hook-trust`**: approving is the user's decision.
  - When our entries are in `hooks.json`, `hub status` asks `hooks/list` too and names
    those that wait for approval: a session with unapproved hooks may have no row to flag.
    `hub agents` flags the Codex sessions that do have one and whose hooks never ran.
- **Acceptance:** tests on a fake `codex`: the exact MCP keys and the exact five hook
  entries (a golden file, C6), with `--no-allow` and with `--no-doorbell`; a foreign
  hook before, between and after ours keeps its position through install, re-install
  and uninstall; re-install changes no byte; a user's own `env` in our entry survives;
  `--dry-run`, an old version, no `codex`, a refused scope and a refused Node each write nothing they
  shouldn't; `command` is the resolved Node, or `--node`'s value as given;
  each warning above appears; a failed second write restores the first; no
  code path writes `trusted_hash`; `hub status` names unapproved hooks and still works
  when `codex` is missing or hangs; `hub agents` flags the Codex row and a Claude row
  reads as before. Real Codex through F0's script: a comment in `config.toml` survives.
  Claude's install tests are unchanged.
- **Notes:** F0's script got a question of its own, `install`; H3 was done by then.
  - **Built (2027-01-01).** Files beyond the list: `src/adapters/codex/mcpEntry.ts` (+test), the golden file
    `src/adapters/codex/hooks.frozen.json`, and in `src/cli/install/codex/` also `port.ts`, `plan.ts`, `approvals.ts`,
    `uninstall.ts`, `codexKit.ts` (the fake `codex`). `src/cli/main.ts` needed no change.
  - **`npm run update:live`** now runs `hub install codex --update` before `hub install claude`. It does nothing
    without hooks of ours in `hooks.json` (an MCP entry alone may be the user's own), and keeps `--node`,
    `--no-doorbell` and `--no-allow` as they were installed. A plain install keeps only the Node.
  - **Whose PATH** finds a bare `node`: E51, and the note that `--node node` prints says so.
  - Two limits of positions: in a group where the user put their own hook **behind** ours, uninstall has to move theirs
    (it says so). Ours in a user's group with another matcher is taken out and added as a group of its own.
  - `env_vars`: variables the user added stay. `--no-allow` removes only `approve`, not another mode.
  - The note about older Codex apps on the same home is printed on a first install; nothing looks for such apps.
  - Uninstall leaves Codex's stored approvals of our hooks in `config.toml`. They name hooks that are gone.
  - `hub agents` also flags a Codex too old for hooks: its hooks didn't run either.
  - Real Codex 0.180.0 (the probe's new question `install`): comments kept, the user's own approved hook stays `trusted` through install and
    uninstall, a second install changes no byte, a turn with the installed entries tells the model who it is, and after
    uninstall both files are byte for byte as before. Our five hooks are listed `untrusted`; approving them is V1's.
  - 40 deliberate faults: 32 caught at first, all 40 after the missing tests were added.
  - `hub status` already names the sessions that run an old server build (`agents.server_build`). That matters
    more for Codex: its hooks run in that server, so an old session keeps old hook behaviour too.

## Phase 3 — Live check and docs

### `[x]` V1 — Real sessions (human gate)
- **Depends on:** H1, H2, H3, I1
- **Files:** this plan's Notes only
- **Steps:** with the user, on their own Codex: install, approve the hooks, then with
  one Claude Code and one Codex session in the same repo check joining, a question
  each way, an edit denied each way, a turn end held once, an idle Codex woken, a
  second Codex session in the same background process, a subagent, a closed TUI, and
  a clean uninstall. Note how much hook activity the TUI shows.
- **Acceptance:** each item recorded as passed, or as a fix or an accepted limit.
- **Notes:** done 2027-01-01, on the user's own Codex (CLI 0.180.0) and Claude Code 2.1.358. Checked in the hub's
  database and both agents' transcripts.

  | Check | Result |
  | --- | --- |
  | Install, approve the hooks | passed: "Trust all and continue", every hook ran afterwards |
  | Joining | passed, both by themselves |
  | Question to an idle Codex / an idle Claude Code | passed: woken without typing, answered after 11 s / 5 s |
  | Edit of a claimed file, by Codex / by Claude Code | both refused, no file made |
  | Turn end held | passed: held once, shown as "Blocked by hook", and it answered. Told "don't use any tools" it didn't answer, wasn't held again, and answered at the start of its next turn |
  | Second Codex in the same shared process | passed: its own hub name; it asked the first, idle one, which woke and answered after 7 s |
  | Subagent | passed: refused as well, and no agent of its own on the hub |
  | Closed window | passed: its hub session ended by itself, within 100 s of its last turn |
  | Clean uninstall | passed: the entry and `hooks.json` are gone. Left in `config.toml` are only what Codex wrote itself: the trusted folder and its approvals of our five hooks. Installed again, they still count as approved |

  - **The hooks ran on 0.179.0, not 0.180.0:** the shared background process is a copy Codex keeps under
    `$CODEX_HOME/packages/app-server-daemon`, and it can be older than the `codex` on PATH. Install checks the
    version of the latter only. Fine here (0.179.0 is the oldest supported). **Fixed:** install reads the copy's own
    `current/codex-package.json` and says when it is behind, and how to update it (`cli/install/codex/background.ts`).
    `hub status` doesn't.
  - It was behind because `codex app-server daemon update` fails from Git Bash: it runs `tar`, and Git's reads `C:` as
    a host name. From PowerShell, with Windows' `tar` first on PATH, it went to 0.180.0. `codex app-server daemon
    version` shows both versions (for D1).
  - The server of the subagent still ran 3 minutes after the subagent and its window were gone (one idle process of
    about 65 MB, no agent on the hub). It was gone once the last Codex window was closed. Accepted: Codex runs it.
  - **Fixed:** a refusal quoted the placeholder "(no task given yet…" as the holder's task. Now the task is left out,
    there, in a refused name and in the live agents Claude Code's `SessionStart` lists (`core/agents/task.ts`).
  - Terminal title: Codex sends `<thread name> | <project>` by itself, but VS Code can't see that Codex runs when
    npm's launcher starts it from Git Bash. `"terminal.integrated.tabs.title": "${sequence}"` shows it (for D1).

### `[x]` D1 — Documentation
- **Depends on:** V1
- **Files:** `docs/codex-adapter.md` (new), `docs/design.md` (survey row, wake shapes,
  phase 3), `docs/development.md` (MCP tools, protocol rule C1), `README.md`,
  `AGENTS.md` (table row, commands), `src/adapters/README.md`; in `docs/development.md` also
  "Updating the live hub", which says hooks need no restart: untrue for Codex
- **Steps:** write with `wiki-doc`. `design.md` calls Codex a sender-side push; it is
  now the receiver's own server that queues, so senders need no Codex knowledge. The doc
  names the accepted limits: decision 3, E29, E35, E37.
- **Acceptance:** doc created; `related:` links both ways; `design.md` agrees with it.
- **Notes:** done 2027-01-01. `design.md` now says that the receiver's own server queues the wake. Two things differ from
  the plan's text: a changed hub variable is said to need `codex app-server daemon stop` and a new window (E37 shows that
  the window that starts the process decides; `daemon restart` wasn't tried), and the page also has V1's findings: the
  background copy's version, the `tar` trouble and the tab title.

---

## Review notes

- **Pass 1, 2026-12-23:** four fresh reviewers, two angles each, 40 findings, about 25
  distinct. The ones that shaped the design were re-read in the code or probed again
  before folding in. What changed:
  - A subagent would have been refused edits to files its own main agent claimed (all
    four found it; `gate.ts` `gateVerdict` with no session). Now C2: the hub session id
    is the root thread id, and a subagent borrows that session. No migration needed.
  - `--no-doorbell` had no way to reach the server. Now `--no-wake` in `args`.
  - The hook tool couldn't be a `defineTool` tool (it answers `null`, adds the nudge,
    returns `isError`). Now its own type (C4).
  - Wake: loops sharing one pid could free each other's slot; a failed command lost
    the question; an error could end the server; no launcher for macOS and Linux.
  - Hook calls had lost the hook context's limits (C7).
  - 0.150.1 dropped: its calls carry no `sessionId`.
  - Install: hand-added entries, tool filters, double hook files, older apps on one home.
  - Order: questions that need a TUI moved to F3; files and dependencies corrected.
- **Pass 2, 2026-12-23:** one fresh reviewer on what the fixes brought in, 7 findings, all
  folded in: unapproved hooks had no row to flag (now `hub status`, and an accepted
  limit); C7's deadline started too late and couldn't see a cancel; a subagent could
  claim under a dead root; taking over a row lost its name, task and flag; a restarted
  server didn't rejoin; two live processes on one thread had no rule; F2 needs F1.
  The author re-read the changed parts afterwards; there was no third outside pass.
- **Pass 3, 2026-12-23:** one fresh reviewer on what F0, F3 and decision 3 changed: 10 findings.
  Checked in the code or asked of Codex (E40 to E42, E32 and E33 redone), then folded in:
  - H3 wasn't buildable: a slot nobody left kept the level at `idle-wake`, and a retry could never
    run because the claim gives up the slot.
  - C7 would have treated a normal first call as late, minutes after the server started.
  - A Codex call without `threadId` could have made a subagent an agent of its own (F2).
  - I1 needed the launcher that H3 was going to write: now H1.
  - A wake before an interrupt is delayed, not lost. The review feared a loss; Codex says otherwise.
  - Decision 3 also covers `/new` and `/clear`: confirmed by the user the same day.
  The author re-read these edits; no outside review followed them.
- **2026-12-24:** the Node rule added to I1 and the MCP entry, after it was built for Claude Code. The
  author's own pass only: it turned up the open PATH question in I1. The same day the question
  about thread names was added to H1, after hub names began to follow Claude Code's.
- **Verdict:** complete, 2027-01-01.

## Risk register

- **Codex moves fast.** `mcp_tool` hooks, `config/batchWrite` and `codex queue` can
  change in any release. Fixtures per version, F0's script to re-check a new one,
  and levels that drop instead of guessing.
- **A wake looks like the user speaking** (E10). The text says otherwise, holds no
  peer words, and is limited to 6 per sender per hour. The agent could still give it
  more weight than it should; V1 looks at this.
- **A wake in a session nobody sees** is possible for 60 s after its window closes, or after
  `/new` or `/clear` (E25). It
  spends quota, and if it needs an approval it seems to wait until someone reopens the session (E29),
  live on the hub and keeping its claims all that time. Accepted (decision 3): only questions, and answers to its own, wake, at
  most 6 per sender per hour, though each such turn starts the 60 s again.
- **Unapproved hooks fail silently** (E11). Install and `hub status` say so.
- **An older Codex on the same home loses all its hooks** (E20) if it doesn't know
  `mcp_tool`. Install can only warn.

## Definition of done

- [x] V1 passed with the user.
- [x] Claude Code's fixtures and expected outputs are unchanged (new ones came with names, not with this plan).
- [x] Reference doc created (via `wiki-doc`) and `related:`-linked.
- [x] `npm run ts-check` and `npm test` green.
