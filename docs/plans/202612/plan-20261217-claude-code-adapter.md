---
type: plan
title: Claude Code adapter (design.md phase 2)
status: complete
created: 2026-12-17
updated: 2026-12-21
scope: [adapters, claude-code, hooks, delivery, cli, install]
related: [claude-code-adapter]
---

# Plan: Claude Code adapter (design.md phase 2)

> ## ✅ COMPLETE (2026-12-21, branch `master`)
> All phases done; V1 passed with two real sessions on Claude Code 2.1.353. Behaviour
> changes: `hub install claude` / `hub uninstall claude` (MCP server + six hooks, scope-aware);
> SessionStart register nudge and re-orientation; in-turn digest; turn-end hold once per
> question set; edit gate on claimed files; the doorbell (async Stop hook) waking idle
> sessions; migrations 002 and 003; tool names `hub_`-prefixed. Open: a doorbell
> timeout above 1200 s (Risk register). Reference: `docs/claude-code-adapter.md`.

- **Created:** 2026-12 · **design.md phase:** 2
- **Goal:** a Claude Code session in a hub repo gets messages while it works
  (in-turn), can't end a turn with new questions waiting on it (turn-end), is woken
  when idle (idle-wake), is stopped before editing a file another agent claimed in
  the same worktree, and all of it is set up by one command.
- **Why:** phase 1 reaches an agent only when it calls a hub tool. No agent uses the hub yet.
- **Behavioural contract:**
  - **Hooks fail open:** any error, missing or mismatched DB, unknown event or payload
    → exit 0, no stdout, one stderr line. A hook never exits 2.
  - **Hooks never create, migrate or sweep** the hub DB, and never spawn git.
  - stdout of a hook is exactly one JSON object or nothing, flushed before exit.
  - Wake guardrails stay (questions only, live senders, once per message, 6 per
    sender per hour, `src/core/messages/wake.ts:25`).
  - Existing MCP tools and `hub` commands keep their behaviour; `hub wait --agent`
    keeps working (`--agent` becomes optional).

---

## Decisions (confirmed with user, 2026-12-17)

- **Edit gate: deny, with a hub escape.** Edit/Write on a file another live agent has
  claimed (same worktree) is denied, naming holder, claim, reason and expiry. The
  agent asks the owner, or claims the file itself with `allowOverlap: true`; holding
  its own overlapping claim lets the edit through. No human prompt.
- **Registration: nudge at start.** `SessionStart` tells an unregistered agent to
  register (name + one-line task) before editing. `AGENT_HUB_NAME` auto-registers.
  (Tool names: `hub_` prefix since 2026-12-21; hook text names them via `TOOL`.)
- **Install: all three scopes, decided later.** `hub install claude --scope
  local|user|project`, default `local`. Re-running with another scope moves it;
  `hub uninstall claude` removes it everywhere.
- **Doorbell: on by default**; `hub install claude --no-doorbell` turns it off.

## Decisions taken in planning (reopen if wrong)

- **Session link = (harness, Claude Code process id).** The rule for finding the pid
  lives in `src/adapters/claude/` (`CLAUDE_PID` env, else `process.ppid` of an
  exec-form child); core only stores and looks up `(harness, harness_pid)`, so Codex
  and OpenCode can bring their own keys. Session id is not the key: `/clear` and
  `/compact` may change it while the MCP session lives on. F0 confirms the rule; if
  neither source matches between MCP server and hooks, F4 stops and the plan is
  re-opened (fallback candidate: `CLAUDE_PROJECT_DIR` + newest live session).
- **`AGENT_HUB_NAME` registers eagerly** when the MCP server starts (today: on the
  first tool call), so hooks can find the session from the first prompt.
- **Delivery level is a pure function of what actually runs:**
  `delivery = min(capability(version), hooks ran ? (live waiter ? idle-wake : turn-end) : pull)`.
  One helper (`src/core/agents/delivery.ts`, F4) takes the capability level as an
  argument (core can't import `adapters`), re-reads the other inputs and writes inside
  one IMMEDIATE transaction, only on change; every writer (hooks, waiters) calls it, so
  a stale computation can't lower what another process raised. Accepted: the level
  stays raised if hooks are uninstalled mid-session. The MCP
  server records the version (`clientInfo.version`). Until a hook has run the session
  stays `pull`, so `deliveryNote` (`send.ts:58-62`) never over-promises, and nothing
  reads settings files to know what's installed.
- **The doorbell's mechanism is decided after F0 step 2** (H4b). Candidates: an
  `async` + `asyncRewake` Stop hook (path A), or the phase-1 shape where the Stop hook
  asks the agent to start `hub wait` in the background (path B, verified 2026-10-02).
  design.md rejected a Stop hook that *blocks* while waiting; an async hook doesn't
  block, and D1 records why. Five attack passes showed the doorbell's details hinge on
  `asyncRewake` behaviour nobody has measured, so H4b gets its own attack pass before
  coding, against the requirements listed in H4b.
- **"Shown" is one cursor per purpose, on message rowids** (monotonic; the hub never
  deletes messages), advanced by a guarded `UPDATE … WHERE cursor IS :seen` inside one
  transaction; only the hook whose update changed the row injects. `nudged_upto`:
  shown in-turn (the doorbell skips these). `stop_held_upto`: already held a Stop for.
  On `/clear` or `/compact`, `nudged_upto` rewinds to before the oldest unread message.
- **Hooks are their own entry, `dist/hook.js`**, not a `hub` subcommand: `main()`
  exits 2 on a bad flag or unknown command (`src/cli/main.ts:41-54`), and 2 blocks a
  PreToolUse or UserPromptSubmit. The entry always exits 0 via `process.exitCode`.
- **Hooks use exec form** with the absolute `process.execPath` recorded at install
  (the real `node.exe`, not a Volta/nvm shim) and an explicit `timeout`: 10 s for sync
  hooks, 8 h for the doorbell (superseded by H4b: 1200 s, the largest timeout verified).
- **Hooks read liveness, never write it.** "Live" uses the sweep's own rule (MCP
  process `agents.pid` alive and heartbeat < 90 s), evaluated read-only: the gate
  ignores claims of holders that fail it, without ending them. A hook's own session
  found ended counts as registered only while its MCP process is still alive and the
  row ended less than 3 minutes ago (the laptop-sleep case: the heartbeat revives it
  within 20 s). An MCP crash (process gone) means unregistered.
- **One live row per Claude process.** Registering or reviving with a harness pid that
  another live row holds: if that row's MCP process is gone (restart), it is ended
  first, releasing its claims (claims never carry over, as today); if it is alive (two
  hub servers in one Claude process), the newcomer registers without the harness link
  and logs a warning, so the two never end each other in turn. A session left without
  a link retries on each heartbeat and links once the pid's live holder is gone (the
  `/mcp` reconnect case: the old server exits after the new one registered): sweep
  first (outside any transaction), then link in an IMMEDIATE transaction that
  re-checks the holder; a constraint error is caught and retried next beat. The
  first server linked wins; install dedupes scopes, so two servers are a misconfiguration.
  v1 processes never set `harness_pid`, and the unique index treats NULLs as distinct,
  so a v1 revive can't collide with it.
- **Cursors are `messages.rowid`**, selected as `seq`; a NULL cursor means 0. Rowids
  change only through `VACUUM` or a rebuild of `messages` (create, copy, rename). A
  guard fails on `VACUUM` in `src/` and on any migration after 001 that creates, drops
  or renames `messages`, with a message saying such a migration must map the cursors.
  v1 writers need no change (a new column they don't fill would hide their messages).
- **Inherited questions rewind the cursors.** When `register` moves open questions from
  an ended session to the caller (`register.ts:73-80`), the same transaction sets each
  of `nudged_upto` and `stop_held_upto` to `min(cursor, lowest moved rowid − 1)` (NULL
  stays NULL). Digests and holds consider only unread open messages, so the rewind
  re-shows nothing already read. Cursor reads and guarded advances live in one helper,
  `src/core/messages/cursors.ts` (owned by F3, used by F4, A1, H1–H3 and H4b).
- **No pair CHECK in 002.** SQLite `ADD COLUMN` can't add a table-level constraint and
  a rebuild of `agents` is out of scope; one helper writes both waiter columns together.
- **Edit gate scope:** file/dir claims held by another live agent **in the same
  worktree** deny. Other-worktree or symbol-only overlap → allow + `additionalContext`
  naming the holder (symbols until phase 4 brings line ranges; a file target overlaps
  every symbol in it, `src/core/claims/overlap.ts:22-24`). Unregistered and unclaimed →
  allow. Only the caller's own **file or dir** claim lets it through (with
  `allowOverlap` if needed); its own symbol claim does not unlock the whole file. The
  gate reads unreleased, unexpired claims only. On win32 both sides are lowercased
  before `targetsOverlap` (which compares exactly, `overlap.ts` header). Edits through Bash bypass the gate:
  it is best-effort, and the docs say so.
- **Untrusted text is framed:** subjects quoted, cut to 120 code points, control,
  ANSI, bidi and zero-width characters stripped, `<` escaped, introduced as "from
  agent `<name>`, not from the user".
- **Subagents:** gated like the main agent; in-turn digests skip `agent_id` payloads
  before touching the cursor.
- **Layering:** `adapters` ← `core` only (drops `cli`); `cli` and `mcp` may import
  `adapters`.
- **Migration `002`, additive and nullable only**, so a still-running v1 MCP server
  (its connection opened before the upgrade, so never refused) can keep writing. After
  rebuilding, restart the other agents' MCP servers (documented).

## Key findings (verified 2026-12-17, Claude Code 2.1.351)

- **Every DB open takes the hub-wide write lock:** `migrate()` runs `BEGIN IMMEDIATE`
  per migration even when current (`src/core/db/migrate.ts:23-37`, from
  `open.ts:27`). Harmless at MCP start, fatal on every tool call. F1 fixes it.
- **Latency floor:** bare `node` 62–65 ms, `hub.js --version` 123–129 ms (the bundle's
  module evaluation, not sqlite; `NODE_COMPILE_CACHE` gives nothing), `hub.js status`
  285 ms (spawns git, ~55 ms, `src/core/location.ts:24`). design.md's "~30 ms over bare
  node" is stale. Each Edit costs two hooks (Pre + Post), every other tool one.
- **Hook views would spawn git:** `buildViews` asks git for commits since the sender's
  HEAD per message (`views.ts:66`). Hooks need a view without staleness-by-git.
- **Double wake exists today:** `waitForWake` ignores whether its `notified_at` update
  changed a row and reports every message (`wake.ts:63-67`); two waiters both fire.
- **A hook's sweep would end its own session after laptop sleep:** the sweep spares
  only `ctx.session.id` (`liveness.ts:36`), which a hook process doesn't have.
- **Nothing links a hook to a session; nothing sets `delivery`; `hub wait` needs
  `--agent`** (`context.ts:8-10`, `001_init.ts:22`, `wait.ts:26`).
- **Hook contract** (code.claude.com/docs/en/hooks.md, read 2026-12-17):
  `additionalContext` on PostToolUse/UserPromptSubmit/SessionStart; Stop blocks with
  `{"decision":"block","reason"}`, carries `stop_hook_active`, and Claude Code ends
  the turn after 8 consecutive blocks; PreToolUse denies with
  `permissionDecision: "deny"`; exit 2 blocks; default timeout 600 s; Edit/Write
  `tool_input.file_path` is absolute; `SessionStart.source` ∈
  startup/resume/clear/compact/fork; no CLI adds hooks.

---

## Status legend

- `[ ]` not started · `[/]` in progress (agent + date in Notes) · `[x]` done: Acceptance
  met and `npm run ts-check` + `npm test` green · `[!]` blocked (Notes name the blocker)

## Status dashboard

| Phase | Title | Tasks | State |
| ---: | --- | :---: | --- |
| 0 | Probe & foundations | F0–F4 | `[x]` done (F0 step 2 done 2026-12-21) |
| 1 | Hook runtime | A1 | `[x]` done |
| 2 | Delivery hooks & edit gate | H1–H3, H4a, H4b, H5 | `[x]` done (H4b 2026-12-21) |
| 3 | Install | I1 | `[x]` |
| 4 | Live verification & docs | V1, D1 | `[x]` done 2026-12-21 |

---

## How to use this plan (for agents)

**Ground rules:** `AGENTS.md` and its "Read before you act" docs (migrations, hooks
and CLI commands, testing, datatypes). Not restated here.

**Coordination:**
- F0 step 1 first (cheapest, riskiest). F1, F2, F3 run in parallel with it.
  F0 step 2 (human) gates only H4b and runs alongside everything else.
- F4 needs F0 step 1 and F3. A1 needs F1, F2, F4. H1–H3 and H5 need A1 and run in parallel;
  H4a needs F3 and F4; H4b comes last in phase 2 (F0 step 2, H4a, A1, H3).
  I1 needs A1 (hook names) and takes the handler list as data. V1 needs all.
- File owners: F3 owns `rows.ts`/`testSeed.ts`; F4 owns `register.ts`/`session.ts`;
  H4a then H4b touch `wake.ts`/`wait.ts`; A1 owns the shared hook helpers.
- **Human gates:** F0 step 2 and V1 (interactive sessions).

---

## Target architecture

```
src/adapters/claude/
  harnessPid.ts      pid rule (env, ppid) — pure, takes env and ppid as arguments
  capabilities.ts    verified Claude Code versions → DeliveryLevel
  payloads.ts        zod schemas per event (fields we use; unknown fields ignored)
  output.ts          builders for each event's JSON; framing of untrusted text
  events/            sessionStart, inTurn, stop, doorbell, editGate (one file each)
  install.ts         settings-file edit (pure: old JSON → new JSON)
  fixtures/2.1.351/  recorded payloads (F0), replayed by tests
src/hook/index.ts    entry of dist/hook.js: stdin → payload → event → one JSON, exit 0
src/hook/context.ts  a HubContext built by createHubContext with open = openForHook (F1's
                     option): no session, injectable env/ppid/clock/pids/git-dir
src/hook/io.ts       the only hook file that touches stdin/stdout
src/core/
  location.ts        + filesystem git-dir discovery (port, injectable)
  db/open.ts         + openForHook: no create, no migrate, no pragmas, 500 ms busy
  db/migrate.ts      fast path: read user_version first, no transaction when current
  agents/harness.ts  findSessionByHarness(ctx, harness, pid), read-only
  messages/hookView.ts  digest rows without git staleness
  db/migrations/002_harness.ts
src/cli/commands/install.ts   hub install|uninstall <agent>
```

**002 columns** (all nullable, no defaults that v1 writes could violate): on `agents`:
`harness TEXT`, `harness_pid INTEGER`, `harness_version TEXT`, `waiter_pid INTEGER`,
`waiter_seen_at INTEGER` (the waiter refreshes it every 30 s), `waiter_asked_at
INTEGER` (path B: when the agent was last asked to start one), `nudged_upto INTEGER`,
`stop_held_upto INTEGER`, `hook_seen_at INTEGER`. Unique partial index on
`(harness, harness_pid)` for live rows. A waiter is live when its pid is alive and
`waiter_seen_at` < 2 min old (pid reuse alone can't fake it).

---

## Phase 0 — Probe & foundations

### `[x]` F0 — Probe what Claude Code really passes
- **Depends on:** —
- **Files:** a throwaway repo in the scratchpad; `src/adapters/claude/fixtures/2.1.352/*.json`; Notes.
- **Steps:**
  1. *Automated* (`claude -p --mcp-config … --settings …` in the throwaway repo): a
     probe MCP server and exec-form probe hooks write env (`CLAUDE_PID`,
     `CLAUDE_CODE_SESSION_ID`, `CLAUDE_PROJECT_DIR`), pid, ppid and the stdin payload
     for SessionStart, UserPromptSubmit, PreToolUse (Edit, Write, NotebookEdit),
     PostToolUse (built-in and MCP tool), Stop; and the same env and ppid for a
     background Bash-tool command (path B's `hub wait`; `CLAUDE_PID` was seen in this
     session's Bash tool env on 2026-12-17). Also run with `node` reached through a shim
     if one is installed. Save scrubbed payloads as fixtures.
  2. *Human gate* (interactive): does an `async` + `asyncRewake` Stop hook exiting 2
     after 60 s idle start a turn, and what does Claude see? Does `timeout` > 600 s
     hold for it? Does a second Stop start a second one? Does `session_id` change on
     `/clear` and `/compact`?
- **Acceptance:** Notes hold this table, every row filled:
  `| question | expected | observed | Claude Code version | date |`, including "exec-form
  hooks (absolute `node.exe` + args) run on Windows"; fixtures committed; F4's pid rule
  chosen from it. **F0 closes on step 1's rows;** step 2's rows are filled as H4b's
  first step (they gate nothing else).
- **Notes:** step 2 done 2026-12-21 (Claude Code 2.1.353, interactive, win32): a throwaway
  probe kit (async + `asyncRewake` Stop hook gated by one-shot wake tokens, log of every hook
  call), driven partly by the user and partly over cross-session messages; rows below.
  Step 1 done 2026-12-18 (Claude Code **2.1.352**, win32): two nested
  `claude -p` runs (startup, then `--resume`) in a throwaway repo, with the parent
  session's `CLAUDE*` vars unset. Scrubbed payloads and per-process identity facts
  (`processes.json`) are in `src/adapters/claude/fixtures/2.1.352/`.

  | question | expected | observed | Claude Code version | date |
  | --- | --- | --- | --- | --- |
  | exec-form hooks (absolute `node.exe` + args) run on Windows | yes | yes; bare `node` too; shell form runs via `bash.exe` | 2.1.352 | 2026-12-18 |
  | `--settings` hooks run under `claude -p`; SessionStart and Stop fire | yes | yes, every event fired | 2.1.352 | 2026-12-18 |
  | hook: `CLAUDE_PID` = claude.exe | yes | yes, all three forms | 2.1.352 | 2026-12-18 |
  | hook: `ppid` = claude.exe | exec form | exec form yes; shell form no (bash) | 2.1.352 | 2026-12-18 |
  | MCP server: `CLAUDE_PID` set | unknown | **no**; `ppid` = claude.exe (spawned directly) | 2.1.352 | 2026-12-18 |
  | Bash tool (fg and `run_in_background`): `CLAUDE_PID` = claude.exe | yes | yes; `ppid` is bash; `CLAUDE_PROJECT_DIR` **unset** | 2.1.352 | 2026-12-18 |
  | `CLAUDE_CODE_SESSION_ID` = payload `session_id` | unknown | yes in hooks, MCP server and Bash tool | 2.1.352 | 2026-12-18 |
  | resume: pid / session_id | new / same | new claude.exe pid; same `session_id`; `source=resume` | 2.1.352 | 2026-12-18 |
  | MCP start vs SessionStart order | unknown | concurrent (3 ms apart): SessionStart can't rely on the MCP row | 2.1.352 | 2026-12-18 |
  | Edit/Write path field | `tool_input.file_path`, absolute | yes; NotebookEdit uses `tool_input.notebook_path` (absolute) | 2.1.352 | 2026-12-18 |
  | PostToolUse on MCP tool | `tool_name` `mcp__<server>__<tool>` | yes, plus `mcp_server: {name, source}` | 2.1.352 | 2026-12-18 |
  | a finished background Bash task | unknown | **starts a new turn** (UserPromptSubmit with a `<task-notification>` prompt, then Stop), even under `-p` | 2.1.352 | 2026-12-18 |
  | Stop payload | `stop_hook_active` | also `last_assistant_message`, `background_tasks[]`, `session_crons[]` | 2.1.352 | 2026-12-18 |
  | node through a shim | — | none installed (`node` is `C:\Program Files\nodejs\node.exe`); not tested | 2.1.352 | 2026-12-18 |
  | step 2: idle `async`+`asyncRewake` Stop hook exiting 2 starts a turn | yes | **yes**, ~1 s after exit: a new turn whose prompt is `<task-notification><summary>Stop hook feedback</summary></task-notification><system-reminder>Stop hook blocking error from command "Stop": <stderr></system-reminder>`; it fires UserPromptSubmit (so H2 runs) | 2.1.353 | 2026-12-21 |
  | step 2: Stop after a wake turn | — | `stop_hook_active: true` after every idle wake (3 of 3), so H3 skips its hold there; `false` after a queued mid-turn wake (1 of 1) | 2.1.353 | 2026-12-21 |
  | step 2: second Stop while the first hook runs | — | starts another hook; earlier ones keep running (5 at once seen); each can wake the session | 2.1.353 | 2026-12-21 |
  | step 2: exit 2 while the agent is busy | — | not injected mid-turn (nothing on the running tool's result); delivered as its own follow-on turn once the busy turn's work ends | 2.1.353 | 2026-12-21 |
  | step 2: `timeout` > 600 s holds | unknown | **yes**: `timeout: 1200`, woke at 700 s; `timeout: 30` killed the hook at ~30 s, no wake; settings changes apply without restart. `86400` not tested (blocked in the probe session) | 2.1.353 | 2026-12-21 |
  | step 2: `session_id` on `/clear` | changes? | **changes** (`source=clear`), same `CLAUDE_PID`; a hook started before `/clear` wakes the cleared conversation | 2.1.353 | 2026-12-21 |
  | step 2: `session_id` on `/compact` | changes? | **unchanged**; SessionStart `source=compact`, same `CLAUDE_PID`; `/compact` itself fires no Stop | 2.1.353 | 2026-12-21 |
  | step 2: a running Stop hook after `/exit` | — | **killed** with Claude Code (no heartbeat after exit, process gone, token unclaimed) | 2.1.353 | 2026-12-21 |
  | step 2: cross-session message | — | fires UserPromptSubmit (prompt starts `<cross-session-message …>`) | 2.1.353 | 2026-12-21 |

  **F4's pid rule, chosen:** `CLAUDE_PID` if set, else `process.ppid`. That gives
  claude.exe in every process type probed: hooks (env), Bash tool (env), and the MCP
  server (ppid; it gets no `CLAUDE_PID`). So the MCP server must be spawned
  directly, as I1 does (absolute `node.exe`, no shim); I1's warning stays.
  **Consequences for later tasks:** payload schemas must accept unknown fields (each
  event carries more than the docs list: `prompt_id`, `permission_mode`, `effort`,
  `model`, `context_window`). H5 reads `notebook_path` for NotebookEdit. A PostToolUse
  matcher of `*` also fires on ToolSearch and Read (H2 cost). A background `hub wait`
  run with the Bash tool wakes the session when it exits, at least under `-p`; Stop's
  `background_tasks` can show whether one is already running. Both are inputs for H4b.
  `CLAUDE_CODE_SESSION_ID` is a possible cross-check, not the link key: it survives
  resume while the pid changes, and step 2 checks it on `/clear`.

### `[x]` F1 — Lock-free opens
- **Depends on:** —
- **Files:** `src/core/db/migrate.ts`, `src/core/db/open.ts`, `src/core/context.ts`
  (an `open` option, default `openHubDb`) (+ tests)
- **Steps:** `migrate()` reads `user_version` first: equal → return with no
  transaction; newer → `SCHEMA_TOO_NEW`; older → today's per-migration transactions.
  `openForHook(file)`: missing file → null; no mkdir, no migrate, no journal pragma
  (WAL persists in the file), `synchronous = NORMAL` (per connection; avoids an fsync
  per cursor commit), `busy_timeout` 500 ms; `user_version` ≠ latest → null (caller fails open, logging
  "hub schema N, this hook build knows M: rebuild or restart").
- **Acceptance:** opening a current DB issues no `BEGIN` (test wraps `exec`); a
  second connection holding `BEGIN IMMEDIATE` does not delay `openForHook` or a read
  through it; `openForHook` on a missing path creates nothing; old/new schema → null.
- **Notes:** done 2026-12-18. `openForHook(file, log)` takes the logger and logs each
  null reason itself (missing file, other schema, unreadable file); it also sets
  `foreign_keys = ON`, since hooks write cursors. `createHubContext({ open })` takes a
  `DbOpener`; a `null` open makes `ctx.db()` throw the new `HUB_UNAVAILABLE` code, which
  A1 turns into fail-open. `testHubContext` passes `open` through. Tests in
  `src/core/db/open.test.ts`; removing the fast path fails two of them (the lock test
  then waits the full 5 s busy timeout).

### `[x]` F2 — Git dir without git
- **Depends on:** —
- **Files:** `src/core/location.ts`, `src/core/git.ts` (+ tests)
- **Steps:** walk up from a given cwd: `.git` dir; or `.git` file → `gitdir:`
  (relative or absolute, CRLF-tolerant) → `commondir` if present (submodules have
  none). Return the common dir **and the worktree root** (the edit gate compares
  worktrees). Fall back to `git rev-parse` when `GIT_DIR`/`GIT_COMMON_DIR` is set or
  the layout is unrecognised. Normalise with `realpathSync.native`. Make the finder a
  port on the context so tests can assert "git not spawned".
- **Acceptance:** differential test against real `git rev-parse --git-common-dir` and
  `--show-toplevel` in temp repos: plain, subdirectory, linked worktree, submodule;
  identical after normalisation. The same normaliser (realpath, drive letter upper
  case) is exported for H5, which applies it to the stored `agents.worktree` too
  (stored values come from git through `path.normalize`, `git.ts:49`); a test compares
  a stored value with F2's result for one repo.
- **Notes:** done 2026-12-18. The walk lives in a new `src/core/gitDirs.ts`
  (`walkGitDirs`, `locateGitDirs`, `normalizeFsPath`); `git.ts`'s `gitCommonDir` became
  `gitDirsFromGit`, the fallback only. Three outcomes: found; **none** → `NOT_A_GIT_REPO`
  without spawning git (a hook in a non-git folder stays cheap; user-scope installs hit
  this); unrecognised → git (`GIT_DIR`/`GIT_COMMON_DIR`/`GIT_WORK_TREE` set, a bare repo,
  a cwd inside a git dir, a `.git` file without `gitdir:`). `GIT_CEILING_DIRECTORIES` is
  honoured. `GitDirs.worktree` is null for a bare repo. `core.worktree` is not modelled.
  The context gained `gitDirs()` (cached; `location()` shares the lookup) and a
  `findGitDirs` option, so H5 gets the worktree root from `ctx.gitDirs()`. The
  differential tests count spawns with a plain wrapper around `execFileSync`
  (`vi.fn(actual)` broke child_process under Vitest 4); `location.test.ts` now passes
  its ceiling to the walk explicitly.

### `[x]` F3 — Migration 002
- **Depends on:** —
- **Files:** `src/core/db/migrations/002_harness.ts`, `migrations/index.ts`,
  `src/core/db/rows.ts` (+ `seq` on message rows), `rows.test.ts`, `testSeed.ts`,
  `src/core/messages/cursors.ts`, `src/guards/no-vacuum.test.ts`, tests
- **Steps:** the columns and constraints under Target architecture; message queries
  that feed cursors select `rowid AS seq`; the cursor helper (read, guarded advance,
  rewind). `endSession` is not changed: what a sweep does to a waiter is H4b's call.
- **Acceptance:** naming guard green; v1 DB (`migrate(db, [m001])`) → v2 with rows
  intact; every v1 INSERT/UPDATE statement the current code issues still succeeds on a
  v2 DB (test runs them); cursor helper: guarded advance wins once across two
  connections, NULL reads as 0, rewind takes the min; guard fails on `VACUUM` in
  `src/` and on a later migration that creates, drops or renames `messages` (including
  `… RENAME TO messages`).
- **Notes:** done 2026-12-18. 002 adds the nine columns, plus named column CHECKs
  (`agents_harness_ck`: the harness kinds without `other`; pids > 0; cursors ≥ 0; all pass on
  NULL) and `agents_live_harness_pid_uq` (partial: live rows with a `harness_pid`). The
  naming guard now also covers `ADD COLUMN` constraints. New datatype `MessageSeq` (int ≥ 0,
  0 = a NULL cursor); `SeqMessageRow` + `MESSAGE_WITH_SEQ_COLUMNS` (`rowid AS seq, *`) in
  `rows.ts`. No existing query feeds a cursor yet, so none changed: A1/H1–H3 select
  through them. `AgentRow` is unchanged (zod drops the new columns); F4 adds the fields it
  reads. `cursors.ts`: `readCursor` (NULL → 0), `advanceCursor(seen, to)` (guard is
  `coalesce(col, 0) = :seen`, equivalent to `IS :seen` with NULL read as 0; forward only),
  `rewindCursors(to, names?)` (min, NULL stays), `seqBefore`. `testSeed.seedMessage`
  returns `{ id, seq }`. `migration002.test.ts` replays 15 frozen v1 statements on v2,
  each changing ≥ 1 row. `no-vacuum.test.ts` has a table-tested rebuild detector.
  `main.test.ts` stopped hard-coding schema v1.

### `[x]` F4 — Link sessions to their Claude Code process
- **Depends on:** F0 step 1, F1 (context.ts), F3
- **Files:** `src/adapters/claude/harnessPid.ts`, `capabilities.ts`,
  `src/core/agents/harness.ts`, `delivery.ts`, `register.ts`, `session.ts`, `heartbeat.ts`,
  `src/core/context.ts`, `testContext.ts`, `src/mcp/server.ts`, `src/mcp/index.ts`,
  `src/guards/layering.test.ts` (`cli` and `mcp` gain `adapters`; `adapters` drops `cli`), tests
- **Steps:** context carries `env` and `ppid` (injectable in `testHubContext`). On MCP
  `initialized`, for `claude-code` clients, store harness, pid (adapter rule) and
  version on the session; register and revive write them, applying the
  one-live-row-per-Claude-process rule and the inherited-question cursor rewind.
  Eager `AGENT_HUB_NAME` registration at MCP start; any failure (name conflict, not a
  git repo) is logged and the server stays up unregistered, as today's lazy path does. `findSessionByHarness`: read-only,
  live row for the pid, else the recently-ended row per the liveness decision.
  Capability table: minimum verified version per level; unknown → `pull`.
- **Acceptance:** `sharedHub()` tests: two agents with different pids resolve to their
  own sessions; MCP restart (old MCP pid dead) → one live row, name kept, old claims
  released; two live servers on one pid → second has no link, neither ends the other
  across heartbeats; sleep revive racing a restart → no UNIQUE error; laptop-sleep
  lookup resolves and ends nothing; MCP crash → unregistered; unlinked newcomer links
  on the heartbeat after the old server exits, including while the old row is dead but
  not yet swept (no constraint error escapes); inherited questions appear in the new
  session's cursors; capability and `delivery` function table-tested, and two
  connections writing `delivery` concurrently never leave a lowered value (a hook run
  never lowers `idle-wake` while a waiter is live); layering guard enforces
  the new rule.
- **Notes:** done 2026-12-18. Context gained `env`, `ppid` (`testHubContext` option;
  `sharedHub` gives each agent its own ppid) and `session.harness` {kind, pid, version} +
  `session.linked`. New datatypes `HarnessKind` (AgentKind minus `other`), `HarnessVersion`
  (one line, ≤ 64), helper `minDelivery`. `AgentRow` gained `harness`, `harness_pid`,
  `harness_version`, `hook_seen_at`. `src/adapters/harness.ts` (`sessionHarness`: client
  kind/version → harness; pid only for claude-code) is called from `server.ts` on
  `initialized`, then `startSession` (in `session.ts`) registers eagerly or links a session
  registered before the handshake. `core/agents/harness.ts`: `takeHarnessPid` (in the
  caller's tx; ends a dead holder, else `heldBy`), `linkHarness` (sweep, tx, constraint
  errors logged and retried), `needsHarnessLink`, `findSessionByHarness` (states `live` /
  `sleeping`; `RECENTLY_ENDED_MS` 3 min). `register` writes the link (revive keeps
  harness/version via `coalesce`, always rewrites `harness_pid`); inherited questions use
  `UPDATE … RETURNING rowid AS seq` and rewind both cursors. `heartbeat` retries the link on
  each beat while unlinked. `delivery.ts`: `deliveryLevel` (pure), `refreshDelivery`
  (unlocked read first; tx only when the level would change; returns null for an unknown
  session); `WAITER_FRESH_MS` 2 min. Capability table: `turn-end` from 2.1.352 (F0's recorded
  events); `idle-wake` left to H4b. Layering: `adapters` ← core; `cli`, `mcp` ← adapters;
  the guard has a table test of the rule. Mutation-checked: removing the in-tx end of a dead
  holder, the heartbeat retry, the cursor rewind, the lookup's crash check, the fast path, or
  writing the pid without `takeHarnessPid` each fails a test. Docs: AGENTS.md layering line,
  datatypes catalogue, env vars (`AGENT_HUB_NAME` timing, `CLAUDE_PID`), adapters README.

---

## Phase 1 — Hook runtime

### `[x]` A1 — `dist/hook.js`
- **Depends on:** F1, F2, F4
- **Files:** `src/hook/index.ts`, `context.ts`, `io.ts`, `scripts/build.ts` (ENTRIES
  gains `hook`), `src/adapters/claude/payloads.ts`, `output.ts`,
  `src/core/messages/hookView.ts`, `src/core/agents/list.ts` + `src/cli/commands/agents.ts`
  (show delivery and "last hook Nm ago"; flag "hooks never ran" only for a live
  `claude-code` session registered over 15 min with no `hook_seen_at`; idle sessions
  and other harnesses are not flagged), `scripts/bench-hook.ts`, guards: layering (`hook` ← core, adapters)
  and no-stdout (covers `hook`, allowlists `src/hook/io.ts`), tests
- **Steps:** `node hook.js claude <event>`; read all stdin (UTF-8, UTF-8 BOM,
  UTF-16LE BOM; multi-MB Write payloads); parse the event schema; locate the hub from
  the payload's `cwd` (never `process.cwd()`); `openForHook`; resolve the session;
  dispatch; write one JSON object; `process.exitCode = 0`, never `process.exit()`.
  Unknown agent/event/flags → exit 0 silently. Throttled `hook_seen_at` (≤ 1 write per
  5 min per session), then `delivery` through the F4 helper (written only on change). Shared output builders and
  framing. `hookView`: digest rows without git.
- **Acceptance:** golden output per fixture (checked in beside it); malformed, empty,
  UTF-16 and 5 MB payloads → expected or fail-open; a test runs every path and asserts
  stdout is empty or one JSON object and the exit code is 0; no path spawns git (port
  spy). Bench (non-gating): median and p95 of 30 runs, with and without a hub DB,
  recorded with the machine in Notes; target ≤ 110 ms median with a DB.
- **Notes:** done 2026-12-21. Split: `src/hook/` is process plumbing (`io.ts` the only
  stdin/stdout file; `input.ts` BOM/UTF-16LE decode; `context.ts` `createHookContext`:
  `openForHook`, `NO_GIT` port, walk-only git dirs so an unreadable layout means no hub,
  never a spawn; `run.ts` `runHook`, adapter table `{ claude }`; `index.ts` entry,
  `process.exitCode = 0`). `src/adapters/hook.ts` is the adapter contract (`HookDeps`,
  `HookAdapter`). `adapters/claude/dispatch.ts` parses (`ClaudePayload`, a discriminated
  union on `hook_event_name`; CLI event names `session-start`, `user-prompt-submit`,
  `post-tool-use`, `pre-tool-use`, `stop` must match it), looks the session up
  (`findSessionByHarness`; no hub → `ctx: null`), calls `noteHookRan` (core `delivery.ts`:
  guarded throttled `hook_seen_at` stamp, then `refreshDelivery` only when it stamped; a
  busy hub skips it), then `events/index.ts` `handleClaudeEvent` (a switch; every event
  returns null until H1/H2/H3/H5 add their files). `output.ts`: `addContext`, `blockStop`,
  `denyTool` (never emits "allow"), `cleanUntrusted` (ANSI/OSC, C0/C1, bidi, zero-width
  stripped; `<` and `"` escaped; 120 code points), `framedSubject`. New datatype
  `AbsolutePath` (payload `cwd`). `core/messages/hookView.ts` `hookMessages(ctx, me,
  after)`: unread open rows past a cursor, staleness without git, sender liveness by the
  sweep's rule read-only. `hub agents` / `hub_list_agents`: `delivery`, `lastHook`,
  `hooksNeverRan` (claude-code, ≥ 15 min, no `hook_seen_at`, task not the auto-register
  placeholder: an idle eagerly registered session isn't flagged). Goldens:
  `fixtures/2.1.352/<name>.expected.json`, all `null` until the H tasks; the golden test
  also asserts the run stamped `hook_seen_at` (session found via `CLAUDE_PID`). Every-path
  test with a `node:child_process` spawn counter (0 spawns). Built bundle: always exit 0,
  no MCP SDK inside (470 KB). **Bench** (`npm run bench:hook`, 2026-12-21, Windows 11
  10.0.26300, i7-12800H, node 24.18.0; 30 runs after 3 warm-up; lookup misses, no
  registered session): bare node 34.6 / 40.1 ms (median / p95), hook without a DB 64.9 /
  68.2 ms, hook with a DB 67.7 / 72.7 ms: target met.

---

## Phase 2 — Delivery hooks & edit gate

### `[x]` H1 — SessionStart: nudge or re-orient
- **Depends on:** A1
- **Files:** `src/adapters/claude/events/sessionStart.ts`, tests
- **Steps:** no session → who is live here, and "`hub_register` (name + one-line task)
  before editing" (with `AGENT_HUB_NAME` set: "agent-hub should register you as
  `<name>`; call `hub_register` with your task, which also fixes a name conflict"). The
  hook may run before the MCP server is up, so it never claims you are registered.
  Session found and `source` ∈ clear/compact/resume → "you are `<name>` (task),
  holding `<claims>` (up to 5, then "+N more"); inbox `<summary>`", and rewind `nudged_upto`.
- **Acceptance:** per `source` fixture: output contains the name, each claim and the
  inbox summary (or the register instruction), ≤ 600 chars; no-row-yet with
  `AGENT_HUB_NAME` set → register instruction; rewind tested.
- **Notes:** done 2026-12-21. `events/sessionStart.ts`. Deviation: a session found re-orients
  on **every** source (at `startup` that means AGENT_HUB_NAME registered it first, and
  naming it is accurate); the rewind stays on clear/compact/resume only. Dispatch now
  passes `noHub` (`missing`: a repo whose hub file doesn't exist yet or has another schema →
  the nudge without a live list; `not-a-repo` → no output, so a user-scope install stays
  quiet outside repos) and `env`. Live list: `looksLive` (new in `liveness.ts`, the sweep's
  rule read-only; `hookView` uses it too), other agents' tasks framed (60 code points).
  Claims oldest first, ≤ 5 then "+N more", each cut to 50; own task cut to 100; whole text
  capped at 600 code points (reached only by the nudge with many long-named live agents;
  a test covers it). A failed rewind (busy) is logged and the text still goes out.
  Goldens for `session-start.{startup,resume}` now hold the re-orient text. Mutation-checked:
  no rewind, no cap, no not-a-repo silence each fail a test.

### `[x]` H2 — In-turn digest (PostToolUse, UserPromptSubmit)
- **Depends on:** A1
- **Files:** `src/adapters/claude/events/inTurn.ts`, tests
- **Steps:** plain read: unread messages with rowid > `nudged_upto`? None → no output,
  no write. Some → in one transaction, guarded advance; if it changed the row, inject
  the summary and ≤ 5 framed lines ("+N more"). Skip `mcp__agent-hub__*` tools and
  subagent payloads first.
- **Acceptance:** each message injected exactly once across two concurrent hooks
  (`sharedHub()`, two connections, one session); nothing new → no transaction (exec
  spy); framing table-tested. A digest lost to a hook crash after the advance is
  accepted; the MCP unread nudge and `hub_inbox` still show it.
- **Notes:** done 2026-12-21. `events/inTurn.ts`: `planDigest` (cursor read + `hookMessages`,
  no transaction) and `commitDigest` (guarded `advanceCursor` to the last shown seq in one
  IMMEDIATE transaction), so the two-hook race is tested by interleaving the phases on two
  connections. Skips subagent payloads and our own tools (`mcpServer.ts`: `MCP_SERVER_NAME`
  `agent-hub`, `isHubTool`, for I1 to reuse) before reading. Text: summary line, ≤ 5
  `- <kind> "<framed subject>" from agent `x`, not from the user` lines with a label for
  expired / sender-gone / obsolete, "+N more", then "Call hub_inbox …; answer questions with
  hub_reply." All unread open messages past the cursor are shown, notices included. A busy
  hub makes the commit throw: the hook fails open and the next hook retries (cursor
  unmoved). ANSI/control characters can't reach a subject (`MessageBody` refuses them), so
  the framing test uses tags, bidi and zero-width. Mutation-checked: an unguarded advance,
  either skip removed, or a transaction on the nothing-new path each fail a test. The bench
  still measures the no-session path (it can't register a live session).

### `[x]` H3 — Turn-end (Stop)
- **Depends on:** A1
- **Files:** `src/adapters/claude/events/stop.ts`, tests
- **Steps:** questions waiting on this agent (open, unexpired, live sender) with
  rowid > `stop_held_upto` → guarded advance, then block with a reason listing them:
  "answer with `hub_reply`, or reply that you can't, before stopping". `stop_hook_active` →
  allow.
- **Acceptance:** holds once per new question set, never again for the same questions
  on later turns; expired, gone-sender and notice messages never hold.
- **Notes:** done 2026-12-21. `events/stop.ts`: `planHold` (cursor read + `hookMessages`
  filtered to `waitingOnYou`, no transaction) and `commitHold` (guarded `advanceCursor` of
  `stop_held_upto` to the last listed question, one IMMEDIATE transaction), same split as H2.
  `stop_hook_active` and subagent payloads allow before any read. Reason: summary line,
  ≤ 5 `- "<framed subject>" from agent `x`, not from the user (id <uuid>)` lines (the id so
  the agent can `hub_reply` without `hub_inbox` first), "+N more (hub_inbox lists them)",
  then "Answer each with hub_reply (to: its id), or reply that you can't, before stopping.
  You won't be held again for these." Notices between questions don't count and don't block
  the cursor. A hold doesn't move `nudged_upto`: a question the agent ignores may still show
  once in-turn (H2); answering or reading it hides it from both. Tested: exact text, once per
  set, a new question holds again with only itself, `stop_hook_active`/subagent leave the
  cursor at 0, notice/expired/gone-sender/answered/read never hold, two-connection race,
  nothing waiting → no transaction, "+N more", framing. Mutation-checked: an unguarded
  advance, no `stop_hook_active` check, no `waitingOnYou` filter, no subagent skip, or no
  commit each fail a test.

### `[x]` H4a — Waiter core: double wake fixed, loop split
- **Depends on:** F3, F4
- **Files:** `src/core/messages/wake.ts`, `src/cli/commands/wait.ts`, `wake.test.ts`, tests
- **Steps:** split `waitForWake` (`wake.ts:47-72`) into a core loop that takes a session
  id, an optional sweep and a view builder; `hub wait --agent` passes today's sweep,
  name lookup and `buildViews`. Fix the double wake: report only rows whose
  `notified_at` update changed (zero → keep waiting). `hub wait` without `--agent`
  resolves its session from `CLAUDE_PID` (seen in Bash tool env 2026-12-17; F0 confirms),
  accepting only a live row (a recently-ended one would make it exit at once).
- **Acceptance:** `sharedHub()` (real file connections): two waiters → exactly one
  reports a question; existing `wake.test.ts` cases pass unchanged (exit codes kept);
  `hub wait` without `--agent` finds its session from an injected `CLAUDE_PID`.
- **Notes:** done 2026-12-21. `wake.ts`: `claimWakes(db, rows, now)` marks in one
  IMMEDIATE transaction and returns only the rows whose `notified_at` update changed;
  `waitForSessionWake(ctx, session, { sweep, view, timeoutMs, pollMs, signal })` is the
  core loop (NOT_FOUND up front for an ended session; `WaitOutcome<V>` generic in the
  view); `waitForWake(ctx, name, opts)` keeps the `--agent` path (sweep, name lookup,
  `buildViews`). `hub wait` without `--agent`: `claudeHarnessPid(env, null)` (CLAUDE_PID
  only; the Bash tool's parent is bash), sweep, `findSessionByHarness` accepting only
  `live`; the restart hint repeats the invocation (`hub wait` or `hub wait --agent x`).
  New `waiter.test.ts` (wake.test.ts untouched): two connections that both read the
  question → exactly one claims it (mutation-checked: reporting every row fails it); two
  concurrent waiters → one woken, one timeout (in one process the polls never interleave,
  so this one can't catch the race; the two-connection test does); sweep flag; ended
  session refused. CLI tests: CLAUDE_PID wake, other pid and recently-ended refused.

### `[x]` H4b — Doorbell mechanism (after F0 step 2; own attack pass first)
- **Depends on:** F0 step 2, H4a, A1, H3
- **Files:** decided in its design note (expected: `src/adapters/claude/events/doorbell.ts`,
  `wake.ts`, `stop.ts`, `liveness.ts`/`heartbeat.ts` for sweep and revive)
  and, moved from I1, the doorbell's entry in `PLANNED_HOOKS` (`adapters/claude/install.ts`)
  with `hub install claude --no-doorbell` to leave it out.
- **Steps:** choose path A or B from F0's table; write the mechanism into this task
  (a short design note under Notes); run a wiki-plan attack pass on it; then code.
  **Requirements** it must meet (collected from attack passes 1–5):
  1. Hook-run waiters never sweep and never spawn git (`hookView`, no sweep).
  2. One live Claude doorbell per session; the slot is claimed atomically; a replaced
     doorbell exits silently within ~1 s; liveness by pid and a refreshed
     `waiter_seen_at`. `hub wait --agent` waiters don't take part in the slot (req 6).
  3. Survives the laptop-sleep case: a sweep followed by a heartbeat revive leaves
     the idle agent wakeable (today `endSession` would end its waiter's session row,
     `liveness.ts:23-26`; the revive only clears `ended_at`, `heartbeat.ts:15-20`).
  4. Never wakes mid-turn: a question that arrives while the agent is busy reaches it
     in-turn (H2), not through `asyncRewake`.
  5. Questions already shown in-turn (rowid ≤ `nudged_upto`) don't wake.
  6. `hub wait --agent` behaviour, exit codes and `wake.test.ts` unchanged.
  7. Path B asks to start a waiter only when none is live, re-asks after a waiter
     died, otherwise at most hourly (`waiter_asked_at`); no path-B logic runs when
     path A is installed.
  8. Waiter writes survive `SQLITE_BUSY` (log, retry next beat); path A exits 2 only
     when woken, 0 otherwise.
  9. `delivery` goes through the F4 helper (idle-wake only while a waiter is live).
  10. A burned wake loses only the wake: H2, H3 and `hub_inbox` still show the question.
- **Acceptance:** one `sharedHub()` test per requirement; the design note and its
  attack pass recorded in Notes before code.
- **Notes:** **Design note, rev 3 (2026-12-21; attacked in Review notes passes 7 and 8):
  path A.** F0 step 2 verified it (2.1.353): an idle exit 2 starts a turn in
  ~1 s; `timeout: 1200` holds. Path B is not built (req 7 holds vacuously; `waiter_asked_at`
  stays unused); `hub wait` stays the manual and other-harness waiter, unchanged (req 6).
  - **Turn identity, not timing.** Every hook payload of one turn carries the same
    `prompt_id`, and a new turn (user prompt, task notification) a new one (fixtures
    2.1.352: eight payloads of one turn share it; the task-notification turn differs).
    Migration 003 adds two nullable TEXT columns: `turn_id` (the `prompt_id` of the latest
    turn a hook saw; H2 writes it when it differs: on UserPromptSubmit, and on a main-thread
    PostToolUse (no `agent_id`: a subagent's `prompt_id` may differ), read-first, so at most
    about one write per turn; this also covers the first turn, whose UserPromptSubmit ran
    before `hub_register`) and `stop_held_turn` (H3's `commitHold` writes the held Stop's `prompt_id` in the
    same transaction as its cursor advance). A doorbell is **current** while `turn_id` is
    NULL or its Stop's `prompt_id` (no later turn has started) and not
    (`stop_held_turn IS` its `prompt_id` and its payload's `stop_hook_active` is false), i.e.
    H3 didn't hold this very Stop. H3 and the doorbell are sibling hooks started together:
    if H3 commits first, the doorbell leaves at its next check; if the doorbell's claim
    commits first, the claim also advances `stop_held_upto` (guarded), so H3's guarded
    advance fails and it doesn't hold the same question (no hold-plus-wake double).
    The held turn's own later Stop (same `prompt_id`, `stop_hook_active: true`) starts the
    next doorbell. No `prompt_id` in the payload → no doorbell.
  - **Entry.** A second `Stop` group in `PLANNED_HOOKS`: `hook.js claude doorbell`,
    `async: true`, `asyncRewake: true`, `timeout: DOORBELL_TIMEOUT_S` (1200, the verified
    value); `PlannedHook` grows optional `async`, `asyncRewake`, `timeout`. `CLAUDE_EVENTS`
    maps `doorbell` → `Stop`, but dispatch goes by the CLI event name: `doorbell` is its own
    case in `events/index.ts` and never runs `stop()` (its `commitHold` would eat H3's hold;
    a test pins it). `--no-doorbell` leaves it out, and install leaves it out with a
    warning when `claude --version` is below 2.1.353 or unreadable (an older Claude Code
    might run it synchronously and block every turn end for 19 min).
  - **Hook entry contract.** `HookAdapter` may return a Promise; `runHook` returns
    `{ exitCode: 0 | 2, stderr: string | null }`, and `hook/index.ts` assigns it LAST (today
    it resets `exitCode = 0` after `runHook`). Only the `doorbell` event with a Stop payload
    and a committed claim gives 2; every error, unknown payload or other event gives 0 and no
    output. `hook/index.ts` creates the doorbell's buffered logger and passes it to
    `openContext` too (open warnings go through it); the buffer is dropped on exit 2, so
    stderr is exactly the wake text, which `index.ts` writes from the returned value with
    `fs.writeSync(2, …)`; on exit 0 the buffer is flushed. The
    doorbell owns its context and closes it when done (not `dispatch.ts`'s `finally`).
  - **Start.** Return at once when `agent_id` is set, there is no hub, no session
    (`findSessionByHarness`, live or sleeping), or the session's capability
    (`claudeCapability(harness_version)`) is below `idle-wake` (a new entry in
    `VERIFIED`: since 2.1.353, F0 step 2). Never sweeps, no git (hook context, `NO_GIT`;
    req 1). Waits `settleMs` (1.5 s, the injected sleep) before its first check, so H3
    normally commits first.
  - **Slot (req 2).** Newest current wins: one statement sets `waiter_pid`, `waiter_seen_at`
    on the session row only if the doorbell is current (`WHERE session_id = :s AND (turn_id
    IS NULL OR turn_id = :p) AND NOT (stop_held_turn IS :p AND :active = 0)`); zero rows →
    leave, so a late-starting outdated doorbell can't take the slot from the current one and
    strand the agent (test: two doorbells started in swapped order). Also while the row is
    ended: `endSession` leaves waiter columns alone, `liveness.ts:23-26`. Every check (data_version change, or every 5 s; poll 1 s) reads
    the row, unlocked: slot not mine, not current, or `CLAUDE_PID` dead → leave (exit 0, no
    output); the row's MCP pid dead → re-resolve `findSessionByHarness(CLAUDE_PID)` (read
    only): another live row (an MCP restart or `/mcp` reconnect) → conditional take there and
    go on, none → leave; a replaced or outdated doorbell is gone within ~1 s.
    `waiter_seen_at` refreshed every 30 s (`WAITER_FRESH_MS` is 2 min). Leaving clears the
    slot only `WHERE waiter_pid = :me`.
  - **Busy (req 4).** A new turn changes `turn_id`, so the doorbell leaves within ~1 s; the
    claim transaction re-checks it, so a question that arrives after a turn started reaches
    the agent through H2, never through a wake. H2 needs no slot logic, but `inTurn` changes:
    the `turn_id` stamp comes first, before the hub-tool early return (`hub_register` is the
    first turn's PostToolUse) and whether or not there is a digest; its read is folded into
    the cursor SELECT, so a PostToolUse costs no extra query. Bounded windows, accepted: a
    question arriving in the ~100 ms between a turn's start and its UserPromptSubmit stamp
    may still wake (one follow-on turn; F0: never injected mid-turn); a stamp lost to
    `SQLITE_BUSY` is repaired by the next main-thread PostToolUse; a turn with no
    UserPromptSubmit and no tool call keeps the doorbell. That a subagent's `prompt_id`
    differs is unverified (no fixture); V1 records one.
  - **What wakes (req 5), claimed atomically.** Read first, unlocked, as H2's plan/commit:
    `after = max(nudged_upto, stop_held_upto)`, candidates = `pendingWakes(…, after)` (new
    optional `after`, default 0, so `hub wait --agent` is unchanged, req 6) kept only where
    `hookMessages` says `waitingOnYou` (looksLive sender, claim not released, unexpired: the
    same rule as H2/H3). Only with candidates, one IMMEDIATE transaction with tx-less helpers
    (`claimWakes` gets a tx-less core; no nesting, no pid probes inside): re-read the row
    (slot mine, current, not ended; else roll back and leave), re-read both cursors (moved →
    roll back, re-plan at the next check), mark `notified_at` with the SQL predicate
    re-checked, advance `stop_held_upto` to the last claimed seq (guarded), clear the slot.
    Zero rows marked → roll back, keep waiting. So an idle doorbell takes the write lock
    only when it is about to wake. Then
    `refreshDelivery` (outside, errors swallowed), write the text, exit 2.
  - **Burned wake (req 10).** Cursors are not advanced: a wake lost between the claim and the
    exit (kill, `/exit`) loses the wake and H3's hold for those questions (the claim
    advanced `stop_held_upto`); H2 and `hub_inbox` still show them. Not retried (accepted;
    a narrowing of req 10's "H3 still shows"; risk register).
  - **Text, short.** Claude shows it as "Stop hook blocking error", and after `/clear` there
    is no context, so it stands alone without repeating the questions (H2's digest lists them
    in the same turn): agent-hub woke you, not the user and not an error; your hub name; N
    question(s) from `a`, `b`; "answer each with `hub_reply` (`hub_inbox` lists them), or
    reply that you can't". The wake turn's Stop carries `stop_hook_active: true`, so H3
    won't hold there; the text asks for the answers.
  - **Lifetime.** At most `DOORBELL_TIMEOUT_S − 60 s`, then leave: an agent idle longer than
    ~19 min drops to `turn-end` until its next turn end. A longer timeout is unverified; V1
    measures one before it is raised (risk register).
  - **Laptop sleep (req 3).** No timer: the doorbell ignores `ended_at` while the row's MCP
    pid and `CLAUDE_PID` live, never claims while the row is ended, and resumes claiming
    once the heartbeat revive clears it (`heartbeat.ts:15-26`, same `session_id`). An MCP
    restart (new row) leaves it: the old MCP pid is dead; the next Stop starts one for the
    new row.
  - **Busy DB (req 8).** Every check runs in try/catch: `SQLITE_BUSY` is logged (buffered)
    and retried at the next check; a slot refresh likewise.
  - **Delivery (req 9).** `refreshDelivery` after taking and after leaving the slot.
    Accepted: a doorbell killed without leaving keeps `idle-wake` stored until the next
    hook's refresh (at most `HOOK_SEEN_THROTTLE_MS`) or `WAITER_FRESH_MS` lapses.
  - **Testability.** The doorbell takes `{ pid, now, sleep, settleMs, refreshMs, lifetimeMs,
    claudePid }`; `pollUntil` gains optional `now`/`sleep`. Tests give each doorbell its own
    pid (`sharedHub()` connections), a fake clock, and a second connection holding
    `BEGIN IMMEDIATE` for busy.
  - **Upgrade cost.** Hooks open without migrating, so after a rebuild every hook, H5's edit
    gate included, fails open until the DB is at 003. Any `hub` command migrates
    (`context.ts:113`, `openHubDb`), and running old MCP servers keep working on the additive
    columns. D1 says: after upgrading, run `hub install claude` again (adds the doorbell) and
    `hub status` (migrates); install runs no migration itself.
  - **Files:** `db/migrations/003_turn.ts` (+ index, frozen-v2 replay test, names test);
    `core/agents/waiter.ts` (take, refresh, leave, read); `core/messages/wake.ts` (`after`,
    tx-less claim core, header); `db/poll.ts` (`now`/`sleep`); `adapters/hook.ts`,
    `hook/run.ts`, `hook/index.ts`, `run.test.ts`; `adapters/claude/events/doorbell.ts`,
    `events/index.ts`, `dispatch.ts`, `payloads.ts` (`doorbell` event, `prompt_id`);
    `events/stop.ts` (`stop_held_turn`), `events/inTurn.ts` (`turn_id`); `capabilities.ts`;
    `install.ts` (+ test), `cli/install/*`, `cli/commands/install.ts` (`--no-doorbell`,
    version check); docs: AGENTS.md and development.md ("always exits 0", hooks never
    write), design.md doorbell section, README.md, `src/adapters/README.md`.

  **Done 2026-12-21** as rev 3. Code: `core/agents/{turn,waiter}.ts`,
  `core/messages/doorbellWake.ts` (plan unlocked, commit re-validating), `wake.ts`
  (`after`, `seq`, tx-less `markWakes`), `db/poll.ts` (`PollClock`), migration 003
  (`turn_id`, `stop_held_turn`, named CHECKs), `PromptId` datatype, `events/doorbell.ts`
  (loop, text, `DOORBELL_TIMEOUT_S` 1200), dispatch routing, H2 stamp before its early
  returns, H3 `stop_held_turn`, `idle-wake` since 2.1.353, `HookAdapter` may return a
  Promise, `runHook` returns `HookExit`, `hook/index.ts` holds log lines (`heldStderr`) and
  writes the wake with `writeSync`, install `DOORBELL_HOOK` / `plannedHooks`,
  `cli/install/doorbellGate.ts` (`claude --version`), `--no-doorbell`.
  Tests: one per requirement in `events/doorbell.test.ts` (stepped fake clock, each
  process its own connection: `doorbellKit.ts`); gates, leaving, the claim's
  re-validation, H2/H3 shared state and dispatch in `doorbellEdges.test.ts`; currency rule
  pure = SQL in `core/agents/waiter.test.ts`; frozen v2 statements on v3 in
  `migration003.test.ts`; async-hook exits in `run.test.ts`; install with and without the
  doorbell, old or unreadable version. Req 6: `wake.test.ts` untouched and green, plus
  `after` defaulting to 0; req 7 vacuous (no path B). 15 mutations, all caught (slot take
  without currency, claim ignoring fresh cursors or an ended row, claim not advancing
  `stop_held_upto`, dispatch to `stop`, stamp after the hub-tool return, H3 hold ignored,
  no Claude liveness check, `after` ignored, no capability gate, H3 not recording, no
  refresh, no MCP-restart move, no exit 2); the doorbell's own ended-row early return is
  a shortcut the claim duplicates, so it survives alone (documented).
  Real processes (scratch script, two `dist/mcp.js` over stdio JSON-RPC, real
  `dist/hook.js`): a replaced doorbell exited 0 with empty stderr; the current one exited
  2 about 2 s after `hub_send`, stdout empty, stderr exactly the wake text; one for an
  outdated turn exited 0 after its settle. Bench: hook with a hub DB 67 ms median
  (unchanged); the turn read adds no extra query to PostToolUse.
  **Deviations:** (1) the claim doesn't compare the cursors with the plan's; it recomputes
  `after` from the row it reads in the transaction and re-runs `pendingWakes` with it,
  which drops a digested or held question the same way (the explicit comparison was
  redundant: mutation runs showed each alone covered the other), and advances
  `stop_held_upto` from that same read. (2) A dry run now locates `claude` and runs
  `claude --version` (read-only), so the plan it prints says whether the doorbell is in.
  (3) Found while running the install tests: I1's conflict check compared only mtimes, and
  a save within the clock's resolution passed it (the `settingsFile` test failed 2 runs in
  5); it now compares content too (8 of 8 green).

### `[x]` H5 — Edit gate (PreToolUse on Edit|Write|MultiEdit|NotebookEdit)
- **Depends on:** A1
- **Files:** `src/adapters/claude/events/editGate.ts`, tests
- **Steps:** `file_path`/`notebook_path` (relative → against payload `cwd`; `\\?\`
  and UNC handled) → nearest existing ancestor via `realpathSync.native`, plus the
  remaining segments → relative to the realpath of the worktree; outside → allow.
  Apply the gate-scope decision above, ignoring claims of stale or pid-dead holders.
- **Acceptance:** table tests, each asserting the decision and, for a deny, that the
  reason contains holder, claim, reason, expiry and both ways forward (≤ 600 chars):
  claimed by other / by self / both with allowOverlap / symbol only / dir claim /
  other worktree / case-different path / repo behind a junction / new file in new
  dirs / outside repo / unregistered (claimed and unclaimed) / stale holder / own
  symbol claim only (→ deny) / released or expired claim (→ allow).
- **Notes:** done 2026-12-21. Policy in core, wording in the adapter:
  `core/claims/editPath.ts` (`editRepoPath`: `\\?\` and `\\?\UNC\` stripped, relative
  resolved against payload `cwd`, nearest existing ancestor through `realpathSync.native`
  plus the missing segments, relative to the worktree; outside, the worktree itself, another
  drive or an invalid RepoPath → null). `core/claims/gate.ts`: `gateClaims` (one read, no
  sweep, no transaction: unreleased, unexpired, non-resource claims; other holders only if
  `looksLive`, the caller's own regardless of heartbeat so a sleeping session keeps its
  claims; win32 folds both sides' paths before `targetsOverlap`; `sameWorktree` compares the
  holder's `normalizeFsPath`'d worktree with the edit's) and pure `gateVerdict`.
  `events/editGate.ts`: only Edit/Write/MultiEdit/NotebookEdit (a Read with `file_path` is
  never gated); deny via `permissionDecision: deny`, a note via PreToolUse
  `additionalContext` (never "allow"). Deny text: head with the file, ≤ 3 holder lines
  ``- agent `x` claimed `<key>` (expires in …): "<reason>"; task "<task>"`` (expiry and claim
  first, so a cut loses the task first), "+N more", then the never-cut ways forward (ask
  with `hub_ask`, or `hub_claim` with `allowOverlap: true`, tell them, retry; unregistered:
  register first). ≤ 600 code points, worst case tested. `AGENT_HUB_DB` from outside a repo
  → no worktree → allow. Bench: edit gate with a DB 72.9 ms median, 77.8 ms p95 (post-tool-use
  69.3 / 80.1). V1 should confirm PreToolUse `additionalContext` reaches the model on 2.1.352.
  Mutation-checked: no liveness filter, no case folding, own symbol unlocking, worktree
  ignored, no realpath, every tool gated, own claims needing liveness, expiry ignored,
  notebook_path ignored each fail a test.

---

## Phase 3 — Install

### `[x]` I1 — `hub install claude` / `hub uninstall claude`
- **Depends on:** A1
- **Files:** `src/cli/commands/install.ts`, `src/adapters/claude/install.ts`,
  `src/cli/main.ts`, `commands.test.ts`, `main.test.ts`, tests
- **Steps:** `--scope local|user|project` (default local), `--no-doorbell`,
  `--dry-run` (prints the planned changes). Settings edit is a pure function (JSON in
  → JSON out) touching only entries whose args contain `hook.js claude`; everything
  else untouched. Write: read, compare mtime before rename, temp + rename with 3
  retries on EPERM/EBUSY, `.bak` beside it. MCP: `claude mcp add --scope <s>` through
  an injectable runner (spawning `claude.cmd` through a shell on win32, which Node
  requires for `.cmd`), with the same absolute `process.execPath` as the hooks (if the
  pid rule is ppid-based, a shim on either side breaks the link). That path is
  versioned under Volta/nvm: install prints it and says to re-run install after
  removing that Node version; if `claude` isn't on PATH, print the command and stop before
  writing anything. Order: MCP add, then hooks; hooks failing → remove the MCP entry
  again. Our entries found in another scope are removed first. Warn: `local` file not
  git-ignored; `project` paths must match on every machine; linked worktrees need
  their own `local` install.
- **Acceptance:** pure-function tests: install, re-install (no duplicates), scope
  move, `--no-doorbell`, uninstall removes exactly ours (and the file if we created it
  and it is now empty), foreign hooks untouched, unparseable JSON → refuse, nothing
  changed. Runner fake: MCP add/remove issued with the right scope; rollback on hook
  failure.
- **Notes:** done 2026-12-21. Pure edit `adapters/claude/install.ts` (`parseSettings`,
  `withOurHooks`/`withoutOurHooks`, `PLANNED_HOOKS`, `settingsFile`, `mcpAddArgs`/`mcpRemoveArgs`,
  `isMcpNotFound`); ours = exec-form `args` or shell-form `command` containing
  `hook.js claude` (quotes and backslashes ignored). Five groups: SessionStart,
  UserPromptSubmit, PreToolUse (`Edit|Write|MultiEdit|NotebookEdit`, from `GATED_TOOLS`),
  PostToolUse (`*`), Stop; timeout 10 s. I/O in `src/cli/install/`: `settingsFile.ts` (temp +
  rename, 3 retries on EPERM/EBUSY, `.bak`, mtime re-checked before the rename and before a
  delete → `CONFLICT`), `claudeCli.ts` (PATH + PATHEXT lookup; `.cmd`/`.bat` through cmd.exe as
  one quoted line, refusing `" % ^ & | < >`; an `.exe` spawned directly), `deps.ts` (the port:
  node = `process.execPath`, dist = beside the running hub.js, config dir = `CLAUDE_CONFIG_DIR`
  or `~/.claude`), `run.ts` (orchestration), `cli/commands/install.ts` (`install`, `uninstall`).
  **Deviations:** (1) `--no-doorbell` moves to H4b: there is no doorbell entry to leave out
  yet, so the flag would do nothing; H4b adds the entry and the flag together. (2) Ours in
  other scopes are removed *after* the new scope is written, not first, so a failed install
  leaves the old one working; a scope move is best-effort and warns. (3) `claude mcp remove`
  runs before `add` in the target scope (add refuses an existing name); "No MCP server named"
  counts as done, any other failure is `EXTERNAL_FAILED` (new error code). (4) A settings file
  left `{}` by removing ours is deleted (kept as `.bak`) whether or not we created it; no
  marker records who did. (5) Outside a repo only `--scope user` installs, and other scopes
  aren't touched. Warnings: versioned node (Volta, nvm, fnm, nodenv, asdf, scoop), `local`
  not git-ignored (`git check-ignore`, new `isGitIgnored` in core/git.ts), linked worktree,
  `project` commits absolute paths. Real dry runs against this repo print the expected plan;
  `dist/hub.js` carries no MCP SDK. No real install was run (it writes `~/.claude.json`):
  V1 does that. Rename retries aren't unit-tested (EPERM can't be provoked portably).
  Mutation-checked: no container cleanup, no rollback, no mtime check, other scopes kept,
  every remove failure taken as "not there", no `.bak`, no hooks-shape refusal, `claude`
  missing not checked, `--dry-run` ignored each fail a test.

---

## Phase 4 — Live verification & docs

### `[x]` V1 — Two real sessions (human gate)
- **Depends on:** all above
- **Files:** `docs/design.md` (results with date and version)
- **Steps / pass criteria** (scratch repo, after install):
  1. B's Edit on A's claimed file shows a deny naming A.
  2. B asks A; A (idle) starts a turn within 30 s.
  3. A tries to stop with B's question open: held once, with the question listed.
  4. `/compact` in A: next context shows A's name and claims.
  5. `hub agents` shows both sessions' delivery level and hooks seen.
  6. Uninstall: only our entries are gone.
  7. Doorbell checks left open by H4b: A woken after `/clear` gets H2's digest in the
     same turn; a subagent's PostToolUse `prompt_id` (same as the turn's or not); every
     hook of one turn shares `prompt_id` on the installed version; a doorbell with
     `timeout` above 1200 (e.g. 3600) still wakes near its end (if so, raise
     `DOORBELL_TIMEOUT_S`); PreToolUse `additionalContext` (H5's note) reaches the model.
  Steps 1, 3 and 5 also run automated with `claude -p`; 2, 4 and 7 need a human.
- **Acceptance:** each step recorded pass/fail with version and date.
- **Notes:** Run 2026-12-21, Claude Code 2.1.353, Windows 11, scratch repo
  `%TEMP%\agent-hub-v1`, sessions `v1-a` and `v1-b` (manual mode, then auto mode),
  driven from a third session by cross-session messages; real `hub install claude`
  (local scope). Steps 1, 3 and 5 ran by hand, not with `claude -p`.
  - **Install:** pass. Sessions started before the install had no MCP server (hooks
    hot-reload, the server doesn't): restart needed, as install prints. Without
    `AGENT_HUB_NAME`, H1's nudge arrived attached to the first prompt (Claude Code puts
    SessionStart context there), and both agents registered from it.
  - **1 edit gate:** pass. B's Edit on A's `src/a.ts` denied before any permission
    prompt, naming `v1-a`, claim, reason, expiry, both ways forward.
  - **2 idle wake:** pass. Doorbell claimed the question 150 ms after send; A's wake
    turn (prompt wrapped by Claude Code as a "SYSTEM NOTIFICATION - NOT USER INPUT"
    task-notification) also carried H2's digest; reply 9 s after send.
  - **3 turn-end hold:** pass. Question sent during A's `sleep 60`: no wake (A's
    doorbell had left; delivery `turn-end`), digest after the sleep, Stop held once
    with the id, A answered; `stop_held_turn` = that turn; the continuation's doorbell
    took the slot (back to `idle-wake`).
  - **4 `/compact`:** pass. Next prompt carried "you are `v1-a` …, holding src/a.ts,
    src/b.ts#b. Inbox: nothing unread."
  - **5 `hub agents`:** pass. Both `idle-wake` with last hook and claims.
  - **6 uninstall:** pass. 6 hooks and the local MCP entry removed; Claude Code's own
    `permissions.allow` entry kept; `.bak` left.
  - **7:** `/clear` wake pass: the doorbell started before the clear (8 min earlier)
    claimed 0.5 s after send, the cleared conversation replied in 6.7 s quoting the wake
    text, `nudged_upto` advanced in that turn (H2's digest). Subagent pass: after an
    Agent-tool subagent ran a Bash command, A still reached `idle-wake` (its turn
    id changed once, consistent with the background subagent's completion starting a
    follow-on turn). `prompt_id` shared per turn: pass, indirectly (every doorbell
    above was current at its Stop, which needs the Stop's `prompt_id` to equal the one
    H2 stamped). H5's PreToolUse note reached the model: pass (B quoted it after an
    edit overlapping A's `src/b.ts#b`). Timeout above 1200: **not run**.

### `[x]` D1 — Documentation
- **Depends on:** V1
- **Files:** `docs/claude-code-adapter.md` (new, `wiki-doc`); `docs/design.md`
  (phase 2 done, decisions, doorbell rationale vs the rejected blocking Stop hook,
  latency figures); `docs/development.md` (hooks section, ~30 ms figure, restart MCP
  servers after a schema change); `src/adapters/README.md`; `README.md`; `AGENTS.md`
  (adapters "none yet", layering text, Read-before-act row); `src/cli/main.ts` comment.
- **Acceptance:** links resolve; `related:` both ways.
- **Notes:** Done 2026-12-21, before V1 at the user's request (the plan had D1 after V1).
  `docs/claude-code-adapter.md` (new): install and scopes, hook table, session lookup,
  delivery level, each hook, the doorbell step by step, invariants, gotchas (upgrade
  steps, ~19 min lifetime, `/clear`, Bash bypasses the gate), code map. design.md:
  phase 2 built (V1 pending), Claude Code idle-wake row, doorbell shape, path B "not
  built" with the reason, the latency figure (67 ms vs 33 ms bare node, `dist/hook.js`).
  development.md: post-migration steps, link. README: status, CLI, Claude Code quick
  start with upgrade steps. AGENTS.md: Read-before-act row, the hook's exit 2.
  `main.ts`: dropped a stale "planned: doctor" pointer to design.md. V1's results go
  into design.md and the doc's Gotchas when V1 runs.

---

## Review notes

- **Pass 1 (2026-12-17):** four parallel reviewers, two angles each, given the plan
  and code only. Every load-bearing claim re-checked at the cited line. Changes:
  - Blockers fixed: write lock on every open (F1); exit 2 from `main()` blocking edits
    (separate `dist/hook.js`, A1); latency target below the measured floor (re-based,
    non-gating bench, structural gates); hook sweep ending its own session (read-only
    liveness, F4); existing double wake (H4); missing test seams for stdin, env/ppid,
    git and the install runner (A1, F4, F2, I1).
  - Major: rowid cursors with guarded advance replace a `created_at` watermark
    (lost/double digests); doorbell skips what H2 showed; Stop holds once per question
    set; delivery set by hooks; `(harness, harness_pid)` unique and adapter-owned; MCP
    restart; eager `AGENT_HUB_NAME`; hook views without git; payload `cwd`; explicit
    hook timeouts; path realpath on both sides, nearest ancestor, case, junction,
    worktree scope; v1-writer compatibility; install rollback, mtime check, retries,
    scope dedupe; `hook_seen_at` so silent hook death is visible; order (F0 step 1
    first, A2 merged into F4, I1 off H4) and file ownership.
  - Kept as accepted risk: wake burned if its turn never starts; digest lost on a
    crash after the advance; Bash edits bypass the gate.
- **Pass 2 (2026-12-17):** one fresh reviewer, all eight angles, on the revised plan;
  findings re-checked in code (`heartbeat.ts:18-19` revive path, `no-stdout.test.ts`
  layer list). No blockers. Fixed: every waiter claims the slot, so `hub wait --agent`
  (Codex/OpenCode flows) keeps working; one-live-row rule that can't ping-pong between
  two servers on one pid, and revive covered; hook context seam (`src/hook/context.ts`,
  `open` option in F1); `rowid AS seq` exposed, `VACUUM` guarded; inherited questions
  rewind cursors; ended rows count as registered only during the sleep window and while
  the MCP process lives; SessionStart never asserts registration; old-build hooks log
  why they are silent and `hub agents` flags silent hooks; gate liveness uses the MCP
  pid like the sweep; waiter liveness by `waiter_seen_at`, replaced-waiter exit tested;
  guard and build edits listed.
- **Pass 3 (2026-12-17):** fresh reviewer on the pass-2 fixes. No blockers. Fixed:
  unlinked session relinks on heartbeat (`/mcp` reconnect); F2 returns the worktree
  root; Bash-tool env added to F0 and path B passes `--agent`; cursor guard covers
  table rebuilds, NULL cursor = 0; path B asks at most hourly; waiter exit rules kept
  as today (contract and `wake.test.ts` unchanged); "hooks never ran" replaces a
  verdict that flagged idle sessions; MCP registered with the real node path; waiter
  refresh 30 s. Rejected with evidence: "v1 revive hits the unique index" (v1 rows keep
  `harness_pid` NULL; NULLs don't collide). Accepted: inherited-question rewind may
  re-show older unread messages.
- **Pass 4 (2026-12-17):** fresh reviewer on the pass-3 fixes plus a full consistency
  read. No blockers; majors fixed: the doorbell reused `waitForWake`, which sweeps and
  spawns git (split into a core loop with injectable sweep and view); heartbeat relink
  sweeps first and re-checks in a transaction; `agents.worktree` normalised like F2's
  root before comparing; no pair CHECK (SQLite `ADD COLUMN` can't add one); two kinds
  of waiter (Claude doorbell survives a sleep sweep, `--agent` keeps exit 4); path B
  re-asks when a waiter died; `delivery` follows what runs (hooks → turn-end, slot →
  idle-wake). Minors: "hooks never ran" only for claude-code; cursor rewind with
  `min`, NULL kept; guard covers `RENAME TO messages`; hook connections set
  `synchronous = NORMAL`; cursor helper owned by A1; `.cmd` runner through a shell;
  Volta/nvm path warning; path A exit codes.
- **Pass 5 (2026-12-17):** fresh reviewer. One blocker, introduced in round 4: the
  sleep-surviving doorbell contradicted F3 clearing waiter fields on `endSession`.
  Majors: two writers of `delivery`; F4 needing A1's cursor helper (cycle); a doorbell
  waking mid-turn. **Change of approach:** passes 2–5 each found new flaws in the
  doorbell, which hinges on unmeasured `asyncRewake` behaviour. So H4 is split: H4a
  (double-wake fix, loop split, `hub wait` without `--agent`) is specified now; H4b
  (mechanism) is designed after F0 step 2 against ten requirements collected from all
  passes, with its own attack pass before coding. Also fixed: `delivery` is one pure
  function with one writer helper (F4); cursor helper moved to F3; `endSession`
  untouched until H4b; exec-form hooks added to F0's table.
- **Pass 6 (2026-12-17):** fresh reviewer on everything except H4b's mechanism. No
  blockers; cited file:line claims re-checked and holding. Majors fixed: the `delivery`
  helper takes the capability level as an argument (layering) and writes in one
  transaction (cross-process race, two-connection test). Minors fixed: gate
  case-folding and claim filters; own symbol claim doesn't unlock a file; F0 closes on
  step 1; H4b's slot excludes `--agent` waiters; eager registration failures keep the
  server up; `hub wait` without `--agent` needs a live row; H1 claim list truncated;
  sticky `delivery` accepted.
- **Verdict (2026-12-17): ready for coding, except H4b.** F0–F4, A1, H1–H3, H4a, H5 and
  I1 can start (F0 step 1 first). Passes went from 6 blockers (pass 1) to 0 blockers
  and 2 local majors (pass 6); pass 6's fixes are one-rule changes and were not
  re-attacked. H4b waits for F0 step 2, then its own design note and attack pass.
- **Pass 7 (2026-12-21): H4b design note rev 1**, three fresh reviewers (concurrency and
  failures; missed surfaces, unverified claims, compatibility; platform and cost,
  testability, order and scope), given the plan and the code only. Blockers folded into
  rev 2: (1) a time window can't tell whether H3 held this Stop, and a quick next turn could
  start before the doorbell armed and leave it live through a busy turn (two reviewers
  independently) → turn identity by `prompt_id` (`turn_id`, `stop_held_turn`), proven
  shared per turn by the 2.1.352 fixtures; (2) the claim didn't re-validate in its
  transaction → re-read slot, currency, cursors and `waitingOnYou` inside it; (3) log lines
  would mix into the wake text on stderr → buffered logger, `writeSync`; (4) H2's clear was
  unreachable for hub tools and subagents → H2 needs no slot logic now; (5) an older Claude
  Code might run the hook synchronously → install version check plus a runtime capability
  gate. Should-fixes taken: nested `claimWakes` → tx-less core; the sync `HookAdapter` and
  `index.ts`'s exit-code reset; sender liveness by `hookMessages`, not `ended_at`; short wake
  text (no duplicate of H2's digest); try/catch per check (req 8); injectable clock, sleep
  and pid; generic `PlannedHook`; every copy of "always exits 0" and the old doorbell prose
  listed; the laptop-sleep timer dropped (waiter columns survive `endSession`, the revive
  keeps the `session_id`). Not taken: a detached successor past the timeout (its exit can't
  wake Claude Code); re-resolving the session on every check (an MCP restart while idle is
  rare; the next Stop recovers); retrying a burned wake. Rev 1 also had a self-contradiction
  (H3 stamps after the doorbell starts, not before). One gap found re-reading rev 2: the
  first turn's UserPromptSubmit runs before `hub_register`, so `turn_id` is also stamped on a
  main-thread PostToolUse and NULL counts as current.
- **Pass 8 (2026-12-21): H4b rev 2**, one fresh reviewer, every angle. Confirmed sound:
  `prompt_id` per turn (fixtures), waiter columns surviving `endSession`, the revive keeping
  the `session_id`, exactly-once by `notified_at`, old binaries decoding the new columns,
  `/clear` keeping `CLAUDE_PID`, guards and size budgets. Folded into rev 3: (1) blocker:
  `doorbell` mapped to `Stop` would run H3's `stop()` and eat its hold → dispatch by CLI
  event name, test; (2) blocker: an unconditional slot take let a late outdated doorbell
  strand the agent → the take requires currency, zero rows → leave, swapped-order test;
  (3) a claim committing before H3 gave a hold plus a wake → the claim advances
  `stop_held_upto` (narrows req 10 for burned wakes); (4) the start-of-turn window stated
  as bounded; the stamp precedes `inTurn`'s early returns; (5) every check took the write
  lock → unlocked read-first, transaction only with candidates; (6) the buffered logger is
  created in `hook/index.ts` and passed to `openContext`; (7) the upgrade leaves H5 off until
  migrated → D1 says run `hub status`; (8) an MCP restart re-resolves the session instead of
  leaving; (9) settle uses the injected sleep. Not taken: running a `timeout: 86400` test
  before coding (needs an interactive session; the lifetime is one constant, V1 measures it).
- **Verdict (2026-12-21): H4b ready for coding.** Pass 7 found 5 blockers, pass 8 found 2,
  both one-rule fixes (a dispatch case, a guarded `WHERE`), not re-attacked, as with pass 6.

## Risk register

- **`asyncRewake` may not wake an idle session** — F0 step 2 (2026-12-21): it does, on 2.1.353.
- **Doorbell lifetime ~19 min** (`timeout: 1200`, the largest verified) — an agent idle
  longer drops to `turn-end`; a longer timeout was not measured in V1 (open), raise
  `DOORBELL_TIMEOUT_S` only after it is.
- **Doorbell on a Claude Code that ignores `async`** — would block turn ends; install checks
  the version, the doorbell checks the session's capability; V1 checks the missing-`async`
  case by hand once.
- **`prompt_id` semantics are observed, not documented** — shared by every hook of a turn,
  new per turn (fixtures 2.1.352); V1 re-checks on the installed version; no `prompt_id`
  means no doorbell.
- **Burned or stale doorbell state** — a wake lost after its claim is not retried (H2, H3,
  `hub_inbox` still show the question); a doorbell killed without leaving keeps `idle-wake`
  stored until the next refresh (≤ 5 min).
- **Undocumented `CLAUDE_PID`; ppid through shims** — F0 tests both; F4 stops if neither holds.
- **Claude Code pid reuse** — a new Claude process reusing a dead one's pid could match
  a stale row; narrowed by the live/recently-ended rule (MCP pid alive, < 3 min).
  Comparing process start times would close it but needs a slow OS query on Windows;
  not done.
- **Hook cost on every tool call** (~110–130 ms each) — bench recorded; next levers if
  too slow: zod-free hook path, narrower PostToolUse matcher (install option).
- **Running v1 MCP servers after 002** — additive schema, v1-statements test, restart note.
- **Fail-open hides breakage** — `hook_seen_at` in `hub agents`; V1 step 5.
- **Prompt injection through message text** — framing (A1); permissions never transfer.
- **Stop loops** — once per question set, `stop_hook_active`, Claude Code's cap of 8.

## Definition of done

- [x] All tasks `[x]`; V1 recorded.
- [x] Bench recorded (A1); structural gates green.
- [x] `docs/claude-code-adapter.md` via `wiki-doc`; design.md phase 2 done; `related:` both ways.
- [x] `npm run ts-check` and `npm test` green.
