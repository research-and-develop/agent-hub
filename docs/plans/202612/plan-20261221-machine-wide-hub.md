---
type: plan
title: Machine-wide hub — every project, joined by default
status: complete
created: 2026-12-21
updated: 2026-12-22
scope: [core, db, agents, claims, messages, mcp, cli, install, adapters, claude-code]
related: [plan-20261217-claude-code-adapter, claude-code-adapter]
---

# Plan: Machine-wide hub — every project, joined by default

> ## ✅ COMPLETE (2026-12-22, branch `master`)
> All phases done; V1 passed on Claude Code 2.1.355 with sessions in two repos and a
> folder, except one missed target the user accepted: hook p95 ≤ 150 ms with 20 servers
> (see V1). Behaviour changes: one hub file per machine; messages across projects, path
> claims per project; every session joins under a default name; user-scope install that
> allows the hub's tools; old rows pruned after 30 days.
> Decisions confirmed with the user 2026-12-21; attack passes 1–3 folded in.

- **Created:** 2026-12 · **design.md phase:** new **2b**, between 2 (Claude Code adapter)
  and 3 (more adapters); D1 adds it to design.md's phase list without renumbering.
- **Goal:** one hub per machine. Agents in any project (or none) see and message each
  other, as Claude Code's built-in `ListAgents` / `SendMessage` allow. Every session
  joins without being asked, never waits on an approval prompt for a hub tool, and is
  told the hub is the preferred way to talk to other agents. Claims stay per project.
- **Why:** the hub only helps if agents use it. Today it covers one repo, needs the agent
  to register, and prompts for each hub tool in manual mode, so the built-in tools are
  the easier path. More adapters (phase 3) should land on the final storage model.
- **Behavioural contract:**
  - File, dir and symbol claims, `hub_who_owns`, `hub_check_conflicts`, the edit gate
    and message `about` targets stay scoped to one project. Two repos with a `src/a.ts`
    never collide. Resource claims (`res:port/…`, `res:db/…`) are machine-wide.
  - No restriction and no redirect on harness built-ins (no hook on `SendMessage` or
    `ListAgents`): the hub is offered as preferred, not enforced.
  - Delivery rules don't change: questions wake, notices don't, metered per sender,
    permissions never transfer, foreign ids are NOT_FOUND.
  - Never deleted: live sessions, their unreleased claims, and threads holding an open
    question whose wait hasn't run out or any unread message to a live agent.
  - Every opt-in has an opt-out: `AGENT_HUB_AUTO_REGISTER=0`, `hub install claude
    --no-allow`, `--scope local|project`.

---

## Decisions (confirmed with user, 2026-12-21)

- **One machine-wide DB** for every project (`AGENT_HUB_DB` still overrides). Every agent
  row records its project. Reverses design.md's "one SQLite file per repo"; old per-repo
  files are left unused (pre-release).
- **Names are unique machine-wide** among live agents, like Claude Code session names:
  `hub_ask` to `v1-a` works from any project. Listings show each agent's project.
- **Auto-registration with a default name**, renamable through `hub_register`, with an
  opt-out env var. The user's condition: a reliable mechanism so dead sessions don't
  flood the table (Phase 2).
- **`hub install claude` allows every hub tool** in Claude Code's permissions, with an
  opt-out (`--no-allow`).
- **`hub install claude` defaults to `--scope user`**; `local` and `project` stay.
- **Retention: 30 days** for ended sessions, released claims and quiet threads.
- **Listing shows all projects, grouped:** this project's agents first with claims, then
  other projects' agents one line each; an argument narrows it to this project.
- **No restrictions or redirects** on built-in agent tools; the hub is offered as the
  preferred agent-to-agent channel in the server instructions and SessionStart text.
- **Doc file names are kebab-case; plans are `plan-YYYYMMDD-<slug>.md`** (decided before
  this plan; done in the same change set as this draft).

## Decisions taken in planning (reopen if wrong)

- **Location:** Windows `%LOCALAPPDATA%\agent-hub\hub.db` (never roamed or synced by
  OneDrive, unlike the profile folder; unset → `<homedir>\AppData\Local`); elsewhere
  `~/.agent-hub/hub.db`. A UNC or
  OneDrive path from `AGENT_HUB_DB` gets a warning (WAL needs local shared memory). If the
  folder can't be created, the MCP server still starts and every tool answers with an
  error naming the folder and `AGENT_HUB_DB`; hooks stay silent. The first open of a
  new file retries the WAL switch and first migration on "database is locked" (many
  sessions start together after a user-scope install).
- **Project = the normalised git common dir** (`normalizeFsPath`, real path, case-folded
  on Windows), found from the filesystem walk alone, in the MCP server, CLI and hooks
  alike (never git, so all three agree), so every worktree of a repo is one project. A
  repo whose worktree is the home folder (a dotfiles repo) counts as no project, or
  every folder under home would share claims. Display name: the main worktree's folder name. A
  session outside any repo, or in a layout the walk can't read (bare repo, `GIT_DIR`),
  has project NULL: it can list, message, be woken and use resource targets, but path
  targets (file, dir, symbol) in `hub_claim`, `hub_who_owns`, `hub_check_conflicts` and
  `about` need a project. Rows from before migration 004 have NULL project and never
  match a path lookup (legacy; only reachable through `AGENT_HUB_DB`). NULL is never "the same project" as anything, NULL included
  (`sameProject(a, b)` is false when either is null; SQL uses `=`, never `IS`).
- **A session's project is fixed at registration** (`agents.project`). Claims copy it
  from the agent row, not from a later cwd; `about` and staleness compare agent rows.
  The edit gate is the exception: it matches claims of the **edited file's** project
  (the hook's walk from the file), since paths are relative to that worktree.
- **Resource claims are machine-wide** (`claims.project` NULL for `resource` targets,
  matched across projects, allowed for sessions with no project, and allowed as a
  cross-project `about`): a port or a shared database is one thing on the machine. Claim
  reads filter `(target_kind = 'resource' OR project = :p)`.
- **Auto names:** `<project-slug>-<n>` (outside a repo `<cwd-folder-slug>-<n>`, fallback
  `agent-<n>`); slug = folder name lowercased, runs of invalid characters → `-`, trimmed
  to fit 48 with the suffix. `n` is chosen **inside** register's IMMEDIATE transaction
  (`registerAgent` takes a name chooser), lowest `n` not held by a live agent and not
  held by one ended less than `RECENTLY_ENDED_MS` ago, so a session swept during laptop
  sleep usually gets its name back; the reviving session's own row is never counted
  against it. No retry loop: writers are already serialised. `AGENT_HUB_NAME` wins over
  the default. `agents.name_auto` (1 = auto; NULL or 0 = explicit, per the
  nullable-column rule; SQL tests `coalesce(name_auto, 0) = 0`) records which kind; `registerAgent` takes the kind explicitly and a revive passes
  the row's own.
- **No second auto-registration for one Claude process.** When another live server
  already holds the harness pid (a `/mcp` reconnect, a `claude mcp` health check), an
  auto registration is skipped; only an explicit name registers unlinked, as today.
- **Reviving a swept auto-named session** tries its own name first and re-picks a default
  name in the same transaction only if a live agent took it (an explicit name keeps
  today's CONFLICT).
- **Questions follow only explicit names,** from an ended holder in the same non-NULL
  project (`coalesce(name_auto, 0) = 0 AND project = :p`).
- **Cross-project messages skip git staleness** (`changed-since` only within one project)
  and refuse `about` (INVALID_INPUT naming why).
- **Short-lived sessions are pruned sooner.** An ended session that never sent, received
  or claimed anything is deleted after 1 day; everything else after 30 days
  (`AGENT_HUB_RETENTION_DAYS`). Bounds the rows `claude -p` runs leave behind.
- **Pruning runs on the MCP server's heartbeat timer only** (never a tool call, never a
  hook, never the CLI), at most once per hour per hub, throttled by a guarded update of
  `meta.last_prune_at` (INTEGER, seeded by migration 004; the guard also fires when
  the stored time is in the future, after a clock change). Each tick reads the value
  first and writes only when due, so idle servers take no write lock. Each transaction selects and
  deletes its candidates itself (no list carried across transactions), stops after
  ~50 ms, and the run yields between transactions until nothing is left or 1 s is spent.
  Whole threads go at once (covers `reply_to`), except the thread holding `max(rowid)`:
  `messages` is a rowid table without AUTOINCREMENT, so deleting the newest row would let
  its rowid (a delivery cursor value) be reused. No `VACUUM`, ever.
- **Upgrade:** the new build ignores per-repo files. `hub status` names a leftover
  `<common dir>/agent-hub.db` when run inside a repo. Old sessions keep their per-repo
  file until restarted; install output and docs say to restart every session. A build
  that meets a different schema version says so in its SessionStart text, not only in
  the log, so one stale checkout silencing hooks is visible.

---

## Status legend

- `[ ]` not started
- `[/]` in progress (agent name + date in the task's Notes)
- `[x]` done: Acceptance met and `npm run ts-check` + `npm test` green (V1: steps
  recorded; D1: links resolve and both gates green)
- `[!]` blocked (explain in Notes; name the blocking task id)

## Status dashboard

| Phase | Title | Tasks | State |
| ---: | --- | :---: | --- |
| 0 | Probe & storage | F0–F2 | `[x]` |
| 1 | Project scoping | P1–P4 | `[x]` |
| 2 | Retention | R1 | `[x]` |
| 3 | Joined by default | J1, S1, S2 | `[x]` |
| 4 | Live verification & docs | V1, D1 | `[x]` |

Keep State in sync: the lowest state among the phase's tasks.

---

## How to use this plan (for agents)

**Ground rules:** follow `AGENTS.md` and the docs its "Read before you act" table names.
Every task's Acceptance includes the guards (`size-budget`, `datatypes`, `migrations`,
`layering`, `no-stdout`) green; a file nearing 300 lines is split, not stretched.

**Coordination:**
- F0 (human gate) starts first, in parallel with F1. F2 after F1. F1 touches the hook
  adapter files too, so nothing else runs alongside it.
- After F2: P1, P3 and R1 in parallel (disjoint files). P2 → P4 → J1 run in series
  (they share `register.ts` and `session.ts`). P2 also waits for P1 (`activeClaims`
  signature and `register.ts` writing the project). S1 after J1 and P3 (shared tool
  files). S2 after F0 only.
- Every doc edit happens in D1, so code tasks never collide on a doc.
- Touch only the files your task lists; claim them first.
- Human gates: F0 (a real Claude Code), V1 (sessions in two repos and a folder).

---

## Target architecture

```
Windows: %LOCALAPPDATA%\agent-hub\hub.db      one file for the machine
other:   ~/.agent-hub/hub.db                  (AGENT_HUB_DB overrides)

agents.project    TEXT NULL     normalised git common dir; NULL = no readable repo
agents.name_auto  INTEGER NULL   1 = a default name the hub chose; NULL = explicit
claims.project    TEXT NULL     the holder's project for file/dir/symbol claims (code
                                refuses one without it); NULL for resource claims
meta (key TEXT, value INTEGER NOT NULL, CONSTRAINT meta_pk PRIMARY KEY (key))
                                STRICT; row last_prune_at = 0
indexes: agents (project) WHERE ended_at IS NULL; agents (ended_at); messages (created_at)
```

- `resolveHubLocation` returns the fixed machine path; git dirs are still found per cwd,
  from the walk, for the project and the worktree.
- `HubContext.project(): ProjectId | null` (lazy; null instead of NOT_A_GIT_REPO).
  Repo-only operations throw NOT_A_GIT_REPO with "`<tool>` needs a git repository".
- The hook's `walkOnly` becomes a project resolver that returns null; the
  `noHub: 'not-a-repo'` variant is removed, so hooks run outside repos.

---

## Phase 0 — Probe & storage

### `[x]` F0 — Probe what Claude Code accepts
- **Depends on:** —
- **Files:** this plan (findings); `src/adapters/claude/fixtures/2.1.353/` if a payload is
  recorded; if the timeout is raised: `src/adapters/claude/events/doorbell.ts`
  (`DOORBELL_TIMEOUT_S`, lifetime), `install.test.ts`, `doorbell*.test.ts`
- **Steps:** on 2.1.353, in a scratch repo, manual mode: (1) which `permissions.allow`
  rule lets every `agent-hub` tool run without a prompt: `mcp__agent-hub`,
  `mcp__agent-hub__*`, or both; at user scope, and whether a project-scope `deny` still
  wins; (2) a user-scope hook runs for a session started outside any repo, and its
  payload `cwd`; (3) the doorbell timeout probe started 2026-12-21 (`timeout: 3600`,
  sleep 3000 s): woke or not; if it woke, raise `DOORBELL_TIMEOUT_S` to 3600.
- **Acceptance:** each result in Notes with version and date; if raised, the doorbell
  tests pass with the new lifetime.
- **Notes:** (3) ✅ woke, 2.1.353, 2026-12-21: an async + asyncRewake Stop hook with
  `timeout: 3600` started 17:57:11Z, slept 3000 s and exited 2 at 18:47:11Z; 80 ms later
  the idle session got the stderr text as a "Stop hook feedback" task notification, and
  its continuation Stop hook started at once (`stop_hook_active: true`). So the timeout
  above 1200 s is honoured. Done: `DOORBELL_TIMEOUT_S` = 3600 (lifetime 3540 s); the
  adapter doc and design.md say ~59 minutes.
  (1) ✅ 2.1.353, 2026-12-21, headless (`claude -p`, `--permission-mode default`,
  isolated `--settings` / `--mcp-config`, user settings untouched): with no rule
  `hub_status` is refused (`permission_denials`); `mcp__agent-hub` and
  `mcp__agent-hub__*` both let it run. S2 writes `mcp__agent-hub`. A project-scope
  `deny` of one tool beats an allow in the `--settings` flag scope (which outranks
  user scope): the tool is removed from the session, not just refused. So a repo can
  still opt out of a hub tool after a user-scope allow.
  (2) ✅ same run style, in a folder outside any repo, hooks from `--settings`:
  SessionStart, UserPromptSubmit, PreToolUse and Stop all ran; payload `cwd` = the
  folder; `CLAUDE_PID` set. (An interactive session there shows the folder-trust prompt
  first; hooks run after it.)
  (4, added) Codex 0.179.0, Windows sandbox `elevated`, `codex exec -s workspace-write`:
  the MCP server is **not** sandboxed (it created `hub.db` under `%LOCALAPPDATA%` and
  registered as kind `codex`), so the machine location works for Codex's MCP server.
  Its shell tool **is**: writing under `%LOCALAPPDATA%` failed with EPERM, so `hub`
  commands run from a sandboxed Codex shell can't open the machine file (phase-3
  adapter: use MCP tools there, or `AGENT_HUB_DB`). Codex hooks not probed.

### `[x]` F1 — Machine-wide location, project identity, test scaffolding
- **Depends on:** —
- **Files:** `src/core/location.ts` (+test), `src/core/project.ts` (new: `projectOf`,
  `sameProject`, display name, slug; +test), `src/core/schemas/` (`ProjectId`),
  `src/core/context.ts`, `src/core/db/open.ts` (create the folder on MCP/CLI open; the
  unwritable-folder error), `src/hook/context.ts`, `src/adapters/claude/dispatch.ts`,
  `events/index.ts`, `events/sessionStart.ts` (drop `not-a-repo`; schema-mismatch line),
  `src/cli/commands/status.ts` (path label, schema, leftover file), `src/core/testContext.ts`
  (a `project` option per agent: matching `findGitDirs` + `fakeGit`, `null` = outside a
  repo; call counters on `fakeGit` and `findGitDirs`), `src/core/db/testSeed.ts`
  (`project` param), `vitest.config.ts` + `src/testSetup.ts` (new: `AGENT_HUB_DB`
  is not set there; `LOCALAPPDATA`/`HOME`/`USERPROFILE` point at a temp folder for every
  test, and the location fallback uses `os.homedir()`, so even a test passing `env: {}`
  lands in the temp folder), `src/hook/run.test.ts` (the "no hub outside a repo" case is
  obsolete: rewrite it for a hook outside a repo reaching its handler),
  `src/guards/no-real-hub.test.ts` (new: under vitest the default location resolves
  inside the OS temp folder)
- **Steps:** as Target architecture. The unwritable folder: tools answer
  `HUB_UNAVAILABLE`-style errors (an existing code if one fits) naming the folder and
  `AGENT_HUB_DB`.
- **Acceptance:** tests: location per platform/env; `projectOf` for a main worktree, a
  linked worktree (same id), a junction/subst path (same id as its real path), Windows
  case, a bare layout (null, with `findGitDirs`/`git` call counts 0 in the hook path);
  `sameProject(null, null) === false`; a repo whose worktree is the home folder → null;
  `projectOf` memoised per process; `LOCALAPPDATA` unset → the fallback; a UNC
  `AGENT_HUB_DB` logs the warning; the folder is created by `openHubDb` and not by
  `openForHook`; a regular file where the folder should be → server starts, a tool call
  returns the error; three processes opening a missing file at once all succeed;
  `hub status` in a temp repo holding a leftover `agent-hub.db` names it; a hook outside
  a repo reaches its handler (no `noHub`). Both gates green.
- **Notes:** done 2026-12-21. Differences from the plan:
  - The setup file is `vitest.setup.ts` at the root (beside `vitest.config.ts`), not
    under `src/` (the layering guard knows no layer for it). It also replaces
    `os.homedir`: tests run in worker threads, whose `process.env` is a private copy
    that libuv's homedir never sees. The guard caught exactly that on the first run.
  - The project has its own port, `findProject` (default `projectOf`, the walk);
    `gitDirs()` keeps the git fallback for install and the edit gate. Memoised per
    context, which is one per process.
  - `openForHook` throws HUB_UNAVAILABLE `{ why: 'schema', found, known }` on another
    schema version instead of returning null, so SessionStart can name both versions;
    a missing file is still null. `noHub` is now `'missing' | 'schema'`.
  - The concurrency test bundles a child entry with esbuild; the layering guard now lets
    test files import esbuild.
  - `testHubContext` gained `cwd`; seeds got `project` in F2 (the column is F2's).
  - Docs touched now (they would be wrong otherwise): datatypes catalogue
    (`ProjectId`), the env var table, the testing notes, the doorbell timeout. The rest
    waits for D1. `hub status` here found a real leftover:
    `D:\dev\agent-hub\.git\agent-hub.db`.

### `[x]` F2 — Migration 004
- **Depends on:** F1
- **Files:** `src/core/db/migrations/004_project.ts`, `migrations/index.ts`,
  `migration004.test.ts`, `migration003.test.ts` (run `migrate(db, MIGRATIONS.slice(0, 3))`),
  `migrations.test.ts` (if it pins the count), `src/core/db/rows.ts`
- **Steps:** add the columns, `meta` with its seeded row, and the indexes in Target
  architecture; names per the migrations rules.
- **Acceptance:** v3 → v4 keeps rows (`AGENT_HUB_DB` can point at an old file); frozen v3
  statements (inserts without the new columns) still run on v4; a v3 build on a v4 file
  gets SCHEMA_TOO_NEW; `last_prune_at` exists with value 0; every new column is
  nullable without a default. Both gates green.
- **Notes:** done 2026-12-21. The table is `meta`, not `hub_meta`: the tool-name guard
  reads any `hub_<word>` as a tool name, so the plan text was renamed throughout. Row
  decoders carry `project` (agents, claims) and `name_auto` (`SqliteBool`, nullable).

---

## Phase 1 — Project scoping

### `[x]` P1 — Claims stay per project
- **Depends on:** F2
- **Files:** `src/core/agents/register.ts` (writes `agents.project`), `src/core/claims/queries.ts`
  (`activeClaims(db, now, project)`), `claim.ts`, `whoOwns.ts` (`who_owns` and
  `check_conflicts`; its live-agent list: the caller's project only), `gate.ts` (its own query filters `project = :p`, `:p` from
  the edited file's walk, before comparing worktrees), tests;
  `src/adapters/claude/events/editGate.ts` (+test); `src/cli/commands/whoOwns.ts`
- **Steps:** register records the project; every file/dir/symbol claim read filters by
  the caller's project, resource claims by none; a new claim stores the agent row's
  project (NULL for a resource); a path target with no project → NOT_A_GIT_REPO
  "`<tool>` needs a git repository for path targets".
- **Acceptance:** `sharedHub()` tests: the same path claimed in two projects → both
  succeed, no overlap, no edit deny, `who_owns` shows only its own project's holder; a
  linked worktree of one repo still overlaps and the gate still tells worktrees apart; an
  agent that registered in X and whose hook cwd is in Y claims under X, and its edit of a
  file in Y is checked against Y's claims only; `res:port/3000` claimed in X overlaps the
  same claim from Y and from a NULL-project session; from a NULL-project session a path
  claim is refused with that code and text, a resource `who_owns` answers, and a mixed
  `check_conflicts` refuses naming the path targets. Both gates green.
- **Notes:** done 2026-12-21. As planned, plus:
  - `activeClaims(db, now, project)` for every scoped read; `allActiveClaims` for
    `hub_list_agents`, which shows each agent's own claims (P3 regroups it);
    `requireProjectForPaths(tool, project, targets)` gives the NOT_A_GIT_REPO text.
  - `hub_who_owns` on an unclaimed target lists this project's live agents for a path,
    and every live agent for a resource (a port is anyone's business). The CLI passes its
    own label, so its error says `hub who-owns`.
  - The gate finds the edited file's repo with `HubContext.gitDirsAt(dir)` (the same
    finder on the file's folder, walk-only in hooks, memoised), then
    `projectFromDirs`; a home-folder repo or no repo means no gate.
  - `send.ts` scopes an `about` overlap by the sender's project for now; P2 adds the
    cross-project rule.
  - Tests: `claims/projectScope.test.ts` (new), cross-project cases in
    `editGate.test.ts` and `gate.test.ts`, the CLI error in `commands.test.ts`.

### `[x]` P2 — Messages across projects
- **Depends on:** F2, P1
- **Files:** `src/core/messages/send.ts` (re-read the original inside the reply
  transaction; NOT_FOUND if gone), `ask.ts`, `views.ts`, `staleness.ts`, `inbox.ts`,
  tests; `src/core/agents/inherit.ts` (new: `inheritQuestions` moved out of `register.ts`
  with the explicit-name, same-project rule; +test), `src/core/agents/register.ts` (call
  site only)
- **Steps:** any live agent on the machine is addressable; a path `about` requires
  `sameProject` (a resource `about` doesn't); `changed-since` only when `sameProject`; `deliveryNote` names the
  recipient's project when it differs; the unknown-name NOT_FOUND text lists at most 10
  names, this project's first, then "+N more (`hub_list_agents`)".
- **Acceptance:** tests: an ask across projects is answered, and `pendingWakes` returns it
  for the recipient; `about` across projects → INVALID_INPUT; a cross-project view and a
  NULL/NULL view make 0 git calls; a same-project view still labels `changed-since`; a
  reply whose original vanished before the transaction → NOT_FOUND, not INTERNAL; an
  auto-named holder's questions and another project's questions are not inherited; an
  explicit same-project name inherits as today; with 30 live agents the NOT_FOUND text
  names 10. Both gates green.
- **Notes:** done 2026-12-22. As planned, plus:
  - The sender's HEAD is resolved only for a same-project recipient (send and reply), so
    a cross-project send spawns no git either, not just the view.
  - A reply inherits the original's `about` only where `aboutAllowed` (resource, or
    same project); the re-read inside the transaction also re-reads the other party.
  - `inheritQuestions(ctx, { id, name, project, explicit })` in `agents/inherit.ts`;
    `register` passes `explicit: true` until J1 passes the real kind. Outside any repo
    nothing is inherited.
  - The delivery note says `b (in y) …` or `(in no repo)`.
  - Tests: `messages/crossProject.test.ts` (inheritance cases included, rather than a
    separate `inherit.test.ts`).

### `[x]` P3 — Listing grouped by project
- **Depends on:** F2
- **Files:** `src/core/agents/list.ts` (+test; `hooksNeverRan` keeps its rule: a session
  whose task is still `AUTO_TASK` is never flagged, so auto-registered idle sessions
  aren't),
  `src/core/schemas/inputs.ts` (`ListAgentsInput { scope?: 'all' | 'project' }`),
  `src/mcp/tools/listAgents.ts`, `hubStatus.ts`, `src/core/status.ts` (projects count,
  DB path, schema version, retention), `src/cli/commands/agents.ts`
- **Steps:** default `all`: this project first (with claims), then other projects, one
  line per agent (name, project, task); `project` narrows; a caller with no project gets
  no "this project" group.
- **Acceptance:** tests: 30 agents in 5 projects → other projects' agents are exactly one
  line each and the whole text is ≤ 4000 characters; both scopes; NULL-project caller;
  `hub_status` shows path, project count, schema and retention. Both gates green.
- **Notes:** done 2026-12-21. `listAgents(ctx, scope)` returns `{ project, agents,
  otherProjects? }`: this project's agents in full, every other live agent one string
  `name — project — task` (task cut at 60, sorted by project then name, `(no repo)` for
  NULL, `(you)` marks the caller). The tool trims full entries to name, kind, task,
  branch, delivery, lastSeen, claims and flags only when set; 30 agents in 5 projects
  fit (`src/mcp/listAgents.test.ts`). `hub agents --scope project`. Status gains
  `liveProjects` and `retentionDays`; `core/retention.ts` (`retentionFromEnv`, used by
  R1) and its env var are documented in the env table now.

### `[x]` P4 — Sessions outside a repo
- **Depends on:** F1, F2, P2
- **Files:** `src/core/agents/register.ts`, `src/core/session.ts`, `src/core/agents/harness.ts`
  (tests only, unless a fix is needed), tests
- **Steps:** registration outside a repo (project NULL, worktree = cwd) works end to end;
  fix what the tests below expose.
- **Acceptance:** tests: an outside-repo session registers, is listed, and gets H2, H3 and
  doorbell delivery (`doorbellKit`); its `hub_claim` / `hub_who_owns` fail with
  NOT_A_GIT_REPO naming the tool for path targets; two Claude processes in different projects keep their
  own sessions through `findSessionByHarness`. Both gates green.
- **Notes:** done 2026-12-22. The tests exposed no bug: no source change.
  - Tests: `adapters/claude/events/outsideRepo.test.ts`. It covers registration (no project,
    folder as worktree, no branch/head); listing (`(no repo)`, and `(you)` for itself);
    `AGENT_HUB_NAME` at start; sweep revive; ask/reply across the repo boundary; H2, H3
    and the doorbell, with the hook contexts' git and project ports at zero calls; three
    Claude processes in two repos and a folder; one name per machine.
  - Path targets: already covered by `claims/projectScope.test.ts` (P1), not repeated.
  - `doorbellKit(hub, version, workerOpts)` places the worker session (e.g. outside a repo).
  - The listing sorts `(no repo)` before project names (`localeCompare`), so a folder
    session's own line comes first.

---

## Phase 2 — Retention

### `[x]` R1 — Prune ended sessions and old threads
- **Depends on:** F2
- **Files:** `src/core/agents/prune.ts` (new: `pruneOld(ctx, { budgetMs, yieldFn })`,
  time from `ctx.now()`; +test), `src/mcp/runtime.ts` (heartbeat timer calls it),
  `src/guards/no-prune-outside-runtime.test.ts` (new)
- **Steps:** as "Pruning" above. Per transaction, in FK order: whole threads whose newest
  message is older than the cutoff, that hold no open question to a live agent or with
  `wait_until > now` or an unread message to a live agent, and that don't hold
  `max(rowid)`; then claims released before the cutoff, or held by an agent ended before
  it, that no remaining message references; then agents ended before the
  cutoff (1 day if they never sent, received or claimed) that no remaining message or
  claim references. `AGENT_HUB_RETENTION_DAYS`: a positive integer; anything else logs a
  warning and uses 30.
- **Acceptance:** tests: nothing live, no unreleased claim of a live agent, no protected
  thread deleted; `PRAGMA foreign_key_check` empty after every transaction; the max-rowid
  thread survives even when expired; 1200 old threads → several transactions, each within
  the budget (injected clock), all gone at the end; the throttle skips a second run
  within the hour without a write attempt and runs after a clock moved backwards; two
  runtimes interleaved on two connections delete each row once; a quiet ended session
  goes after 1 day, one with a thread after
  30; env parsing (`0`, `-1`, `abc` → 30); the guard finds no call outside `runtime.ts`.
  Both gates green.
- **Notes:** done 2026-12-21. `pruneOld(ctx, { retentionDays, clock?, yieldFn? })`
  in `core/agents/prune.ts`; the runtime calls it on every heartbeat tick (one run at a
  time per process) and logs a bad `AGENT_HUB_RETENTION_DAYS` once at start. Batches of
  100 rows per DELETE, in FK order, inside a transaction until 50 ms are spent; 1 s per
  run. Difference from the plan, on purpose: sessions use one rule, "ended more than a
  day ago and nothing references them". A session that sent, received or claimed
  anything is referenced by those rows, which live for the retention period, so it is
  kept as long; but once they are gone it goes at once, rather than 30 days after it
  ended. Safe because a sweep stamps `ended_at` with the sweep time, so a session
  ended during laptop sleep is never a day old when it wakes; a deleted row just means
  the session registers again. Tests: `agents/prune.test.ts`, `retention.test.ts`, the
  guard `no-prune-outside-runtime.test.ts`.

---

## Phase 3 — Joined by default

### `[x]` J1 — Auto-registration with a default name
- **Depends on:** P4
- **Files:** `src/core/agents/register.ts` (name chooser and name kind inside the
  transaction; revive; skip an auto registration when the harness pid is held),
  `src/core/agents/defaultName.ts` (new, +test), `src/core/session.ts`
  (`startSession`, `requireSession`), `src/core/context.ts` (`autoName` →
  auto-register policy; `AGENT_HUB_AUTO_REGISTER`)
- **Steps:** MCP sessions auto-register at `initialized` and on the lazy path unless
  `AGENT_HUB_AUTO_REGISTER=0`; the CLI never registers. `hub_register` renames and sets
  `name_auto = 0`.
- **Acceptance:** table tests for slugs (spaces, unicode, 60-char folder, leading digits or
  dashes, empty → `agent`); the lowest free `n` skips names ended < 3 min ago but not the
  reviving session's own; two servers registering back to back get distinct names; a
  swept auto-named session revives under its own name (and keeps `name_auto = 1`), or
  under a new default name if a live agent took it; an explicit one gets CONFLICT as
  today; a second server for a Claude process whose pid is held makes no row; the opt-out
  leaves the session unregistered with today's nudge. Both gates green.
- **Notes:** done 2026-12-22.
  - `ctx.autoRegister` (`named` | `default` | `off`) replaces `ctx.autoName`. Only a
    context created with `defaultNames: true` (`src/mcp/index.ts`) gets `default`; the CLI
    and hooks stay `off`. `autoRegisterFromEnv` takes 0/false/no/off; unknown values
    warn and keep it on.
  - `AGENT_HUB_NAME` is an explicit name (`name_auto = 0`) and still registers with
    `AGENT_HUB_AUTO_REGISTER=0`: the opt-out only stops default names.
  - `registerSession(ctx, { name: { kind: 'explicit', name } | { kind: 'auto', prefer? }, task, kind })`;
    `registerAgent` (`hub_register`) is the explicit wrapper and writes `name_auto = 0`.
    The revive passes the row's own kind. `autoRegister()` was removed.
  - Default names: `agents/defaultName.ts`. The stem is `projectDisplayName` (the main
    repo's folder, shared by its worktrees) or the cwd's folder; a drive root falls back
    to `agent`.
  - Added beyond the plan: ended rows of the session's own harness process don't hold
    their name, so an MCP server restarted inside one Claude process gets its old default
    name at once instead of waiting 3 minutes.
  - A new default-named session whose harness pid a live server holds throws
    NOT_REGISTERED (`why: 'harness-held'`), naming the holder; nothing was written yet.
    A revive in that state still goes unlinked, as before. Not added: a heartbeat retry.
    The next tool call tries again.
  - Open questions to an ended default-named session stay with it, even after a restart
    in the same Claude process. A follow-up could let them follow inside one harness
    process.
  - Env row `AGENT_HUB_AUTO_REGISTER` added to `development.md` (as R1 did for retention).
  - Left for S1: the SessionStart text for an unregistered session still says to call
    `hub_register`; `hub_register`'s description still says everything needs it.
  - Tests: `agents/defaultName.test.ts` (slugs, stem, env values),
    `agents/autoRegister.test.ts` (joining, reuse after 3 min, restart in one process,
    revive both ways, held pid, opt-out, CLI never joins, heartbeat never joins),
    `mcp/multiAgent.test.ts` (join at the handshake, then rename).

### `[x]` S1 — The hub offered as the preferred agent channel
- **Depends on:** J1, P3
- **Files:** `src/mcp/server.ts` (`SERVER_INSTRUCTIONS`), `server.test.ts`,
  `src/adapters/claude/events/sessionStart.ts` (+test: its `liveHere` list becomes this
  project's agents plus a count of the others), tool and code text that says
  "repo": `src/mcp/index.ts:3`, `tools/hubStatus.ts`, `tools/listAgents.ts`,
  `tools/register.ts`, `tools/reply.ts`, `src/cli/main.ts` (usage), `src/core/messages/inbox.ts`,
  `src/core/gitDirs.ts` (error text)
- **Steps:** instructions: the hub connects the agents on this machine, any harness, any
  project, and is preferred over a harness's built-in agent messaging (every harness,
  claims, staleness, wakes idle agents). SessionStart tells an auto-named agent its name
  and how to rename and describe its task; when its row doesn't exist yet (the hook and
  the MCP server start together) and auto-registration is on, it says the name comes
  with the first hub reply, never "call `hub_register` first".
- **Acceptance:** `SERVER_INSTRUCTIONS` ≤ 1200 characters and SessionStart text ≤ 600,
  both naming tools only as `${TOOL.x}`; neither matches
  `/do not use|never use|instead of SendMessage|forbidden/i`; SessionStart tested with a
  row, without a row (auto on), without a row (auto off), and with 30 agents in 5
  projects (≤ 600 characters). Both gates green.
- **Notes:** done 2026-12-22.
  - `SERVER_INSTRUCTIONS` became `serverInstructions(ctx.autoRegister)`. Its join line
    depends on how the session joins: a default name, `AGENT_HUB_NAME`, or opted out
    ("call `hub_register` first"). The instructions are sent before the name is chosen,
    so the default name itself isn't in them.
  - The preference is one sentence ("Prefer it to a harness's built-in agent messaging:
    …"), plus a line on messaging any agent by name and one saying file claims stay in
    this repo while `res:` claims are machine-wide.
  - SessionStart with no row: `AGENT_HUB_NAME` → "registers you as `x` as it starts";
    auto-registration on → "a default name (`<slug>-<n>`) as it starts", with the slug
    from the hook's own project/cwd (none when the hub file doesn't exist yet); off → the
    old "not registered… before editing" text. With an auto-named row, it says the name
    is a default and how to rename.
  - The live list is this project's agents, then "N more elsewhere (`hub_list_agents`)".
    Over the 600-character cap it lists fewer names instead of cutting the text, so the
    count always survives.
  - Texts reworded: `hub_register` and `hub_reply` descriptions, the inbox hint ("against
    your code as it is NOW"), CLI usage line, `mcp/index.ts` header, and the
    NOT_A_GIT_REPO text (it no longer says there is no hub to join).
  - Not changed: `docs/design.md:149` still says "against the repo"; that's for D1.
  - Tests: `server.test.ts` (all three modes: join line, preference sentence, regex,
    ≤ 1200, tool names from `TOOL`); `sessionStart.test.ts` (auto-named row, no row with
    auto on / off / `AGENT_HUB_NAME`, folder slug outside a repo, the elsewhere count, 30
    agents in 5 projects, tool names); `hook/run.test.ts` (wording).

### `[x]` S2 — Install: user scope by default, hub tools allowed
- **Depends on:** F0
- **Files:** `src/adapters/claude/permissions.ts` (new, pure: add/remove our allow rule;
  +test), `src/adapters/claude/install.ts` (`DEFAULT_INSTALL_SCOPE`), `src/cli/install/run.ts`
  (+test), `src/cli/install/otherInstalls.ts` (new: local `agent-hub` entries of other
  projects in `~/.claude.json`; +test), `src/cli/commands/install.ts`
- **Steps:** default `--scope user`; add the F0-verified rule to `permissions.allow` in the
  scope's settings file (ours = that exact string); a scope move removes it from the
  other scopes too; `--no-allow` leaves it out and removes an earlier one; uninstall
  removes only it; a user-scope install lists other projects that still have a local
  install (they would run the hooks twice) with the command to remove each; install and
  `hub status` check that the recorded `dist/hook.js` still exists.
- **Acceptance:** tests: rule added once, never duplicated, the user's own allow and deny
  entries kept; `--no-allow`; uninstall; the dry run prints the rule; other projects'
  local installs are listed; a missing hook file is reported; `run.ts` stays under 300
  lines. Both gates green.
- **Notes:** done 2026-12-22. Only dry runs were made against the real Claude Code
  config; the first real install is V1.
  - **Added: `hub uninstall claude --scope <scope>`.** Plain uninstall cleans every
    scope, so as the "remove the other project's local install" command it would also have
    removed the new user install. The note prints `node "<dist>/hub.js" uninstall claude
    --scope local`, to be run in each listed folder.
  - Other projects come from `projects.<folder>.mcpServers["agent-hub"]` in
    `.claude.json` (`InstallDeps.stateFile`; in `CLAUDE_CONFIG_DIR` when set). Skipped:
    this project (the scope move cleans it) and folders that are gone. Not found:
    committed project-scope installs, and local hooks with no MCP entry.
  - `settings.permissions` in an unknown shape is refused before anything changes, like
    `hooks`. A hand-written `mcp__agent-hub` can't be told from ours, so uninstall
    removes it.
  - `--no-allow` isn't remembered: a later install without it adds the rule again (as
    with `--no-doorbell`).
  - `--scope project` also warns that the allow rule is committed for everyone.
  - `hub status` reports a missing recorded `hook.js` or node executable
    (`missingHooks` in JSON), for the scopes that apply to this cwd. Install says which
    dead hooks it replaces.
  - Files: `adapters/claude/permissions.ts`, `cli/install/otherInstalls.ts`,
    `cli/install/where.ts`; tests in `permissions.test.ts`, `cli/install/userScope.test.ts`
    and `run.test.ts` on the shared `installKit.ts`.
  - For D1: README, AGENTS.md (Commands) and `claude-code-adapter.md` still say the
    default scope is `local`, and don't mention `--no-allow` or `uninstall --scope`.

---

## Phase 4 — Live verification & docs

### `[x]` V1 — Two repos and a folder (human gate)
- **Depends on:** all above
- **Steps:** after `hub install claude` (user scope), sessions in repo X, repo Y and a
  non-repo folder, manual mode: (1) all three auto-registered, no approval prompt for any
  hub tool; (2) X asks idle Y → Y woken; (3) the folder session asks X and is answered;
  (4) X and Y claim the same relative path → both succeed, no deny; (5) `hub agents`
  groups by project; (6) `hub status` names a leftover per-repo file; (7) `npm run
  bench:hook` while 20 MCP servers heartbeat on the machine file: median and p95 recorded
  against the per-repo baseline (67 ms median, 2026-12-21); accept p95 ≤ 150 ms; and a
  `hub_list_agents` call with 30 live agents (the sweep checks every pid) under 100 ms.
- **Acceptance:** each step recorded pass/fail with version and date.
- **Notes:** done 2026-12-22, one miss accepted by the user: hook p95 in (7). Rerun it when
  the machine is quiet. (Claude Code 2.1.355, node 24.18.0, Windows 11 10.0.26300).
  - Real user-scope install, 2026-12-22: MCP server connected, 6 hooks and the allow rule
    added, the user's own hook and rules kept.
  - (1)-(5) pass, 2026-12-22, manual mode, sessions in `repo-x`, `repo-y` and a plain
    folder; checked in the DB, the files and all three transcripts:
    - (1) joined as `repo-x-1`, `repo-y-1`, `plain-1` without being asked; no approval
      prompt for `hub_list_agents`, `hub_ask`, `hub_inbox`, `hub_reply` or `hub_claim`
      (the only ones called). Claude Code's own edit prompts appeared, as expected.
    - (2) idle `repo-y-1` was woken 0.6 s after the question; answered in 6.1 s.
    - (3) `plain-1` asked idle `repo-x-1`: woken after 0.3 s, answered in 3.9 s.
    - (4) both hold `src/a.ts`, one claim per project, `overlapping: []`; both edits
      went through.
    - (5) `hub agents` groups by project, the folder session under "(no repo)".
  - Seen: `claude mcp get` starts the server, which leaves a short-lived, already ended
    `agent-hub-1` row; the 1-day rule for sessions that did nothing removes it.
  - (6) pass, 2026-12-22: `hub status` names `.git/agent-hub.db` as a leftover.
  - (7) 2026-12-22, `npm run bench:hook -- --servers 20` (new option: real `dist/mcp.js`
    processes on the bench DB). `hub_list_agents` with 30 live agents: pass, median
    1.3-3.0 ms, p95 at most 3.8 ms. Hook p95 at most 150 ms: **not reliably met**. Edit
    gate p95 in four runs: 160.8, 110.1, 184.0, 157.0 ms (hook with a DB 133.8, 102.3,
    197.5, 152.7). Windows Defender was using about 1.6 cores just before the fourth.
    The machine was noisy: bare node alone had a median of 40-65 ms against 33 ms on
    2026-12-21. Interleaved runs show no measurable cost from this plan: pre-plan hook
    (`eede688`) against today's, 84.4 / 83.5 ms median for post-tool-use, 84.3 / 88.6 for
    the gate; quiet DB against one with 20 servers, gate median 96.5 / 103.7 ms, p95
    202.1 / 217.4.

### `[x]` D1 — Documentation
- **Depends on:** V1
- **Files:** `docs/design.md` (storage decision reversed with the reason; phase 2b; Phase 1
  decisions on names, inheritance, retention), `docs/claude-code-adapter.md` (scope,
  permissions, auto-join, outside-repo sessions, upgrade), `docs/development.md` (DB
  location, env vars `AGENT_HUB_AUTO_REGISTER`, `AGENT_HUB_RETENTION_DAYS`, the
  `AGENT_HUB_DB` default, migration 004 test, the test setup file), `docs/datatypes.md` (`ProjectId`,
  `ListAgentsInput`), `README.md`, `AGENTS.md` (Architecture: one file per machine;
  commands line), `src/adapters/README.md`
- **Acceptance:** every link and anchor resolves; this plan's `related:` lists
  `claude-code-adapter` and that doc lists this plan. Both gates green.
- **Notes:** done 2026-12-22. Beyond the listed files: `package.json` (description) and
  `.agents/skills/wiki-audit/AUDIT-CHECKLIST.md`, which still described one file per repo.
  AGENTS.md gained one rule: two null projects are never the same project.

---

## Review notes

- **Pass 1 (2026-12-21):** four parallel reviewers, two angles each (missed surfaces +
  unverified claims; two agents at once + failures; compatibility + platform/cost;
  testability + order/scope), given the plan and code only. Findings re-checked at the
  cited lines (`session.ts:26`, `register.ts:66,106`, `send.ts:127-140`,
  `claims/queries.ts:15`, `run.ts:148`, `open.ts:57`). Changes: (1) blocker: reviving a
  swept auto-named session collided with a reused name → names ended < 3 min ago are
  skipped, revive re-picks; (2) blocker: "auto names never inherit" had no data →
  `agents.name_auto`; (3) blocker: `claims.project NOT NULL` impossible as an added
  column → nullable, code refuses new rows without it; (4) blocker: `meta.value`
  would compare text in a STRICT table → INTEGER, row seeded by 004; (5) blocker: no test
  could place agents in two projects → F1 extends `testContext` and `testSeed`; (6)
  blocker: "parallel" tasks shared `register.ts`, `session.ts`, docs → P2 → P4 → J1 in
  series, inheritance moved to `inherit.ts`, all docs in D1; (7) blocker: `claude -p`
  runs would pile up for 30 days → 1-day retention for sessions that did nothing; (8)
  blocker: other projects' local installs would double the hooks under a user install →
  S2 lists them; (9) the "retry next n" step was dead code (register is already one
  IMMEDIATE transaction) → choose `n` inside it; (10) prune moved off the request path to
  the heartbeat timer with a time budget, candidates chosen inside each transaction,
  clock-skew guard, no VACUUM; (11) a reply could hit a pruned original → re-read inside
  the transaction; (12) the contract said open questions are safe but the rule didn't
  protect expired-wait ones to live agents → rule and contract aligned; (13) claims are
  matched in code, not by an index on path → no new claims index, `activeClaims` and the
  gate query take the project; (14) hooks outside a repo were broken between F1 and P4 →
  the hook-side changes moved into F1; (15) Windows: `%LOCALAPPDATA%` instead of the
  profile (OneDrive), UNC warning, unwritable folder behaviour; (16) NULL project equality
  pinned; (17) a session's project fixed at registration; (18) a schema mismatch is shown
  in SessionStart; (19) vague acceptance items given numbers; guards in every task; F0
  first; text surfaces listed in S1; `status.ts` owned by P3. Not taken: a project filter
  on `findSessionByHarness` (the hook's cwd can legitimately differ from the registered
  project; pids are machine-wide either way); skipping auto-registration for `claude -p`
  (not reliably detectable from the MCP server; the 1-day rule bounds it).
- **Pass 2 (2026-12-21):** two fresh reviewers, four angles each, told to find only new
  problems. Re-checked at `send.ts:115`, `whoOwns.ts:38`, `sessionStart.ts:35`,
  `open.ts:26`, `vitest.config.ts`. Changes: (1) blocker: P1 needed `agents.project`
  written, which only P4 did → register writes it in P1; (2) tests would create the real
  machine file → vitest setup file and a guard; (3) every second MCP server for one
  Claude process would auto-register a duplicate → skipped when the pid is held; (4)
  SessionStart racing auto-registration → its no-row text; (5) machine-wide lists in
  SessionStart, `who_owns` and the NOT_FOUND text → scoped or capped; (6) the gate's
  project comes from the edited file, not the agent row; (7) revive kept neither the name
  kind nor its own name → explicit name kind, own row excluded; (8) concurrent first open
  → retries and a three-process test; (9) the prune throttle wrote on every tick → read
  first; (10) `name_auto NOT NULL DEFAULT 0` broke the nullable-column rule → nullable;
  (11) resource claims are machine-wide; (12) unread messages to live agents protect
  their thread; claims of live agents protected even when expired; (13) the walk is the
  only project source everywhere; a home-folder repo is no project; `LOCALAPPDATA`
  fallback; the hook file's existence checked; S1 after P3; portable unwritable-folder
  test; named prune parameters. Nothing new on: migration 004 across builds, prune FK
  order, file sizes, the doorbell.
- **Pass 3 (2026-12-21):** one fresh reviewer, all eight angles, new problems only.
  Re-checked at `src/hook/run.test.ts:133`. Changes: path vs resource targets stated
  once and applied to `claim`, `who_owns`, `check_conflicts` and `about` (resource rows
  have NULL project, so reads filter `resource OR project = :p`); the test setup sets
  only the temp home folders (an `AGENT_HUB_DB=:memory:` there would contradict the guard
  and split spawned processes), the fallback uses `os.homedir()`, and the obsolete
  outside-repo hook test is rewritten; `name_auto` NULL counts as explicit; legacy rows
  never match; `hooksNeverRan` keeps its `AUTO_TASK` rule; a sandbox risk; a sweep-cost
  check in V1. Nothing new on: prune FK order, the max-rowid rule, name and harness-pid
  uniqueness, the gate's project, concurrency, task ordering.
- **Verdict (2026-12-21): ready for coding.** Pass 3 found no blocker; its fixes are
  wording and scope, folded in without a fourth pass.

## Risk register

**How these are handled:** each one fails soft. Hooks fail open and stay silent, and
tools answer with a `CODE: message` that says how to fix the problem, so nothing here
blocks an agent's work. No mitigation is built before there is evidence for it. When a
risk needs checking (V1 step 7, a user report, a probe), check it then, decide how to
handle what turned up, and record the result under the risk.

- **One writer lock for the whole machine** — heartbeats and hook writes queue on it;
  writes are tiny, WAL readers don't block; V1 step 7 measures it.
- **Doorbells re-check on every commit anywhere** — `data_version` changes on any write,
  N sessions × N doorbells; each check is one unlocked indexed query; V1 step 7.
- **One stale checkout migrates the shared file** and silences other builds' hooks — the
  SessionStart line and `hub status` make it visible; restarting the sessions fixes it.
- **A hub in the user's folder outlives repos** — retention bounds it; no VACUUM, so the
  file doesn't shrink; `hub status` shows counts.
- **Rowid reuse after deletes** — the max-rowid thread is never pruned; a test pins it.
- **Mixed versions during upgrade** — old sessions on per-repo files; restart note.
- **Harness pid reuse across projects** — unchanged risk (pids were already machine-wide);
  the recently-ended window stays 3 min.
- **One sweep now reaches every project** — an agent back from laptop sleep may end other
  projects' stale sessions and release their claims; same rule as before, wider reach.
- **Sandboxed harnesses can't reach the machine file** — `%LOCALAPPDATA%\agent-hub` is
  outside a sandbox's writable roots (Codex, a sandboxed Bash tool); the per-repo file
  sat inside the workspace. The unwritable-file error names a sandbox as a possible
  cause; `AGENT_HUB_DB` is the workaround; phase-3 adapters must decide.
- **The sweep checks every live pid on the machine** on each read; V1 step 7 measures it.
- **A user-scope hook points at one checkout's `dist/hook.js`** — a rebuild, move or
  delete breaks hooks in every session on the machine; install and `hub status` check the
  file, uninstall is one command.
