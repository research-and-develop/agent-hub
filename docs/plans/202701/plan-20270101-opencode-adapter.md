---
type: plan
title: OpenCode adapter
status: active
created: 2027-01-01
updated: 2027-01-01
scope: [adapters, opencode, plugin, delivery, cli, install]
related: [plan-20261223-codex-adapter, codex-adapter, claude-code-adapter]
---

# Plan: OpenCode adapter

> ## IN PROGRESS
> Phase 0, P1 and P2 are done: in a test setup each OpenCode session is an agent with the hub's tools. It can't be installed yet.
> Next: P3 and P4. Reviewed twice. The mechanism was proven first on the real OpenCode 2.7.0 with a scratch home and a fake model
> (see [Evidence](#evidence)).

- **Created:** 2027-01 · **design.md phase:** 3
- **Goal:** `hub install opencode` makes every OpenCode session on the machine a full hub member: it joins by itself,
  sees messages while it works, is held once at a turn end while a question waits, is refused edits to files another
  agent claimed, and is woken when idle in an open window.
- **Why:** the third harness, and the first where one process serves many sessions.
- **Behavioural contract:** Claude Code and Codex behaviour and output stay byte for byte the same. Everything fails
  open: a broken hub never stops an OpenCode turn. No schema migration. No runtime dependency. The user's
  `opencode.json` is never written.
- **Minimum version:** OpenCode 2.7.0, where everything below was seen.

## Decisions (confirmed with user, 2027-01-01)

1. **A plugin, not an MCP entry.** OpenCode shares one MCP server per folder between all its sessions (O1). The plugin
   starts **one hub server process per session** and passes the hub's tools through.
2. **Present means open or working.** A session is on the hub while a window or tab has it open, or while it works.
   About a minute after that it leaves and its claims are released. **Only a session open in a window is woken.**
3. **Subagents act as their parent session.**
4. **Waking is on by default;** `--no-doorbell` leaves it out.
5. **`hub install opencode` adds one plugin folder** and leaves `opencode.json` alone.
6. **2.7.0 or newer only.** 1.x has another plugin system and is not supported.

Told to the user, no objection: two of the hooks are experimental. If an update drops one, that feature goes, the user
is told, and OpenCode keeps working.

## Evidence

"Probe": run 2027-01-01 on Windows with the real `opencode.exe` 2.7.0, scratch XDG folders and a fake model on
localhost. Repeat it with [`scripts/probe-opencode/`](../../../scripts/probe-opencode/README.md). "Window": the same in real TUI windows. "Source": read at tag `v2.7.0`.

| # | Fact | How known |
| --- | --- | --- |
| O1 | One MCP server process per folder, shared by its sessions; a call names its session only in `_meta["ai.opencode/sessionID"]` | probe |
| O2 | A folder `plugins/<name>/` with `server.js` and `tui.js` in the config folder loads by itself: no `package.json`, no config entry, no approval | window |
| O3 | Server plugins run inside the OpenCode server (Bun 1.4.4), one instance **and one evaluation of the module** per folder; `globalThis` is shared between them | probe |
| O4 | Changing `server.js`, or a `config.json` it imports, unloads and loads the plugin within a millisecond, in every folder; `globalThis` survives. Deleting the folder unloads it | probe |
| O5 | A Node child started from the plugin with `dist/mcp.js` answered `initialize` after 60 to 90 ms (a first start up to 600 ms); a round trip takes 0.15 ms (median of 200). It was gone 1.5 s after the OpenCode server was killed. 64 MB working set, 25 MB private | probe |
| O6 | `session.hook("experimental.step")` runs before a model call. Messages it adds are stored in the history and reach that call as **user** messages. `first` is true at the start of a turn, false later in it and after a hold | probe |
| O7 | `session.hook("experimental.idle")` runs when a turn is about to end. `session.synthetic` inside it keeps the turn going, as one execution. It does not run after an interrupted or failed turn | probe |
| O8 | Both hooks are experimental: the step hook is only in the types, the idle hook only in the plugin package's README. Registering an unknown hook name is silent. Work without a model call, such as a manual compaction, runs neither and still ends as `succeeded` | source |
| O9 | An error thrown in `tool.hook("execute.before")` refuses `write`, `edit` and `patch`, and its text reaches the model. Also for a `write` from Code Mode, which comes as its own call with `codemode: true`. Text added to `result.content` in `execute.after` reaches the model with the edit's result | probe |
| O10 | The tools that edit text files are `write` and `edit` (input `path`) and `patch` (`patchText`). A model gets `patch` or the other two, never both. The patch format is Codex's with four differences: any `*** Environment ID:` is ignored and the patch applied here, `*** End of File` lines may come before `*** Move to:`, paths are trimmed, and a heredoc around the patch may use any word and a `cat` | source; the environment line: probe |
| O11 | `session.synthetic` starts a turn in an idle session after 20 to 30 ms, also after a failed or interrupted turn. In a busy session it joins the running turn. After a server restart it took 1.2 s. In a session with a staged revert it succeeds and starts nothing | probe, over HTTP; the revert: source |
| O12 | Called from the plugin with the session open in a window, it starts a turn too. The window shows only its `description` (`◈ agent-hub: 1 question from agent-b`), never its text | window |
| O13 | Hooks of a subagent carry the child's session id; `session.get` gives its `parentID`. A fork has no `parentID`. Subagents run in the background: the parent's turn can end while one still works, and its result wakes the parent later | probe; the fork: source |
| O14 | Session events reach every plugin instance, whatever the folder. `session.execution.*` name no folder | probe |
| O15 | A plugin's window part sees the session shown and the open tabs, and can call its server part over RPC in the folder it names. The server part's signal fired 8 ms after the window was killed, and at once on a normal close. A call was held for 50 s without trouble | window; the 50 s: probe |
| O16 | The RPC is unavailable until the folder is loaded, for a window that just opened about 1.5 s | window |
| O17 | The background server keeps running after the last window closes | window |
| O18 | A tool added after the turn's first step began is not in its first request. Waiting in the `prompt` hook until it is added is enough | probe |
| O19 | Plugin tools never ask for permission; only a rule that denies the whole tool hides them | source |
| O20 | OpenCode's session ids are `ses_…`, not UUIDs; the hub's `SessionId` must be one (`ids.ts`) | source |
| O21 | A folder is unloaded after 60 minutes without session activity (`experimental.location_idle_timeout`), also while a window has it open. A held RPC call then fails with `rpc.unavailable`; calling again loads the folder, 0.4 s after the unload | probe, with 4 s |
| O22 | `session.renamed` looks the same for a typed title and a generated one | source |
| O23 | After a compaction that succeeds (`session.compaction.ended`) the notes added before it are gone, and the next turn starts with `first` true | probe |
| O24 | A plugin tool may run for 62 s; no limit was found in the source | probe + source |
| O27 | A turn that OpenCode resumes after its server restarted goes on in the middle, so its next step has `first` false | source |
| O25 | Text added to `system` in the `context` hook reaches the model; the hook runs once per model call | probe |
| O28 | A side thread (`/btw`; the flag `side_threads`, off by default) is a session without a `parentID`; its `fork.sessionID` names the main session, as in a plain fork. Its hooks carry its own id. Only `metadata.sideThread` in the event `session.forked` tells the two apart, and later `GET /api/experimental/session/:id/side/metadata` | probe |
| O29 | The flag `machines` is off by default: `gpu:/…` and `local:…` are then plain file names. With it on, `local:<path>` is this machine, and there is a `cd` tool: relative paths start from the session's working directory, not its folder | probe; the `cd`: source |
| O30 | `session.moved` names the new folder. After it the session's hooks run only in the destination's instance. A destination that wasn't loaded yet misses the event | probe |
| O26 | The config folder is `OPENCODE_CONFIG_DIR`, else `$XDG_CONFIG_HOME/opencode`, else `~/.config/opencode` | source |

## Key contracts

- **K1. The hub's database is never opened inside OpenCode.** The plugin runs in the process that serves all windows; a
  lock wait there would stop every session. All hub work happens in the child. The plugin only starts children and
  passes JSON.
- **K2. One child per root session.** Its hub session id is a UUID (version 8) made from the SHA-256 of
  `opencode:<root session id>`, so a resumed session finds its own row. Widening `SessionId` instead would make older
  builds fail on such rows.
- **K3. The plugin names itself.** It connects as client `agent-hub-opencode`, with OpenCode's version. Only that
  client gets the hidden tool `opencode_hook`, and nothing joins before a call names the session (`_meta.threadId` and
  `_meta.sessionId`, both the root's id, as for Codex). An ordinary MCP entry in `opencode.json` keeps today's behaviour.
- **K4. Every hook call but `wait` has a deadline,** 5 s in the plugin. Then the plugin cancels the call and OpenCode goes
  on. The child marks no message as shown once the call is cancelled or 2.5 s old, and never returns an error. `wait` has no
  deadline and no age limit: only a cancel ends it. Three missed deadlines in a row count as a dead child. A tool call may
  take 150 s (`hub_ask` waits up to 120).
- **K5. Only one thing the plugin does may throw into OpenCode:** the refusal of an edit. Everything else catches and logs.
- **K6. Peer text is data.** Notes reach the model as user messages (O6, O11), so they start with our own words, subjects are
  framed as elsewhere, and a wake or a `description` holds only our words and agent names.
- **K7. One registry per OpenCode process** (`globalThis`, a fixed key and a small fixed shape), with one record per root
  session: its child, the child's build and folder, and the state of K8. It survives an unload. An unload cancels the
  session's `wait` and starts the 60 s of grace for that folder's sessions only. The next instance takes the records over and
  keeps a child whose build and folder are still right.
  **Every other replacement of a child that answers goes in one order:** start the new one, send `open`, which takes the row over
  (`session.ts` `takeOver`), then stop the old one after its running calls. So claims survive an update, also during a long
  tool call, and the hub sees a moved session in its new repo.
- **K8. State, not events, decides.** The record holds `windows` (who has it open), `busy` (the sessions of its tree that are
  executing: the root and its subagents), `turn`, `held`, `lastEnd` (`normal`, `other` or none), `start` (what the next
  orientation is for) and `floor`. After every change, and when an instance loads, one function compares what should be with
  what is:
  - a child for the session's present folder and build runs while `windows` or `busy` isn't empty, and for 60 s after;
  - a `wait` is pending exactly while a window has the session open, the root isn't executing, its `lastEnd` isn't `other`,
    waking is on, no revert is staged (O11), and the last `wait` didn't end because another process holds the session.

  So a reload, an unload after 60 minutes (O21), a move or a second window needs no rule of its own. A `step` or an edit also marks
  its session as executing, in case the start event came before the instance listened.
- **K9. One instance acts for a session:** the one whose folder is the root session's. Events reach all of them (O14); the
  others ignore them. After a move that is the destination, which reads the session's folder when it loads, so a missed
  `session.moved` does no harm. Looking up or making a record has no `await` in it.
- **K10. What a subagent's calls do:** its tools and edits go to the root's child, as the parent, and don't end the parent's
  `wait`. Its execution events count for `busy` only. Its steps, its idle and its prompts are ignored. `hub_register` is refused in the plugin.
  A side thread is treated the same, as a subagent of its main session (O28). One whose `session.forked` was missed is an
  agent of its own, as a fork is.

---

## Status legend

- `[ ]` not started
- `[/]` in progress (agent name + date in the task's Notes)
- `[x]` done: Acceptance met and `npm run ts-check` + `npm test` green
- `[!]` blocked (explain in Notes; name the blocking task id)

## Status dashboard

| Phase | Title | Tasks | State |
| ---: | --- | :---: | --- |
| 0 | Foundations | F0–F2 | `[x]` |
| 1 | The plugin | P1–P6 | `[/]` P1, P2 done |
| 2 | Install | I1 | `[ ]` |
| 3 | Live check, docs | V1, D1 | `[ ]` |

## How to use this plan (for agents)

Follow `AGENTS.md` and the docs its table names.

- F0, F1 and F2 may run in parallel. P1 follows F2; P2 follows P1 and F0.
- After P2: P3, P4 (needs F1), P5 and I1 may run in parallel; P2 leaves a stub for each file they fill. P6 comes last.
- V1 needs the user: real windows with a real model.

## Target architecture

```
OpenCode window ── tui.js ── RPC "watch" (open sessions, renewed every 50 s; answers a notice to show) ─┐
                                                                                                        ▼
OpenCode server ── server.js (one instance per folder) ── registry in globalThis: one record per root session
   hooks: prompt · context · experimental.step · experimental.idle · tool execute.before / execute.after
   tools: hub_*  (ctx.tool)                                │ MCP over stdio
                                                           ▼
                                    node dist/mcp.js  (one per session: the hub as it is)
                                      hub_* tools · opencode_hook {event, …}
```

- **Joining.** A child starts when its session is open in a window or tab, or first works. Ending one closes its stdin, which
  ends the session and releases its claims (`src/mcp/index.ts` `shutdown`).
- **`opencode_hook` events.** A note is `{text, description}`: the text is for the model, the description is the one line a
  window shows. All words are made in the child.

  | Event | When | Answer |
  | --- | --- | --- |
  | `open` | a record starts or changes its child | it joins; `start` (`new` or `resume`) and `floor`, the last message position |
  | `step` (`turn`, `start`) | before each model call of a root session | notes: orientation if `start` is set, digest |
  | `idle` (`turn`, `held`) | the turn is about to end | the note that holds it, or none |
  | `edit` (`cwd`, `paths`) | before `write`, `edit`, `patch` | a refusal, or a note, or none |
  | `wait` (`turn`, `held`, `floor`) | K8 | pending, then a note and a receipt; or at once `elsewhere`, when another live process holds the session |
  | `unwake` (receipt) | the wake didn't start a turn | none; the messages may wake again |

- **Turns.** A step with `first` starts one: the plugin makes its id, and `held` becomes false. It also makes one when the record
  has none (O27). A hold sets `held`; the turn goes on under the same id (O6). `wait` passes both on, `held` as `stopHookActive`,
  as Codex does; else a session that was held could not be woken (`waiter.ts` `isCurrent`).
- **`start` and `floor`** come from the record's first `open` and stay when a child is replaced. `session.compaction.ended` sets `start`
  to `compact`. It stays set until a step was answered. The first turn clears `floor`.
- **A session that had no turn since it was opened** waits with the turn its row has, as `held`, and only for messages later
  than `floor`. So opening an old session starts nothing by itself.
- **Words.** Descriptions: `agent-hub: you are <name>`, `agent-hub: 2 messages`, `agent-hub: a question is waiting`,
  `agent-hub: 1 question from <name>`. The wake text is the one Codex gets.
- **The hub's instructions** (`initialize`) go into the system prompt in the `context` hook, the same text each time.
- **Telling the user.** A `watch` answers with a notice that the window shows as a toast, once per problem and window: the hub
  can't be started (with the path and `hub install opencode`), or a hook of OpenCode is gone.
- **Layout:**

  ```
  src/plugin/             a new layer: what runs inside OpenCode. May import core/schemas, core/z and adapters/opencode
    server.ts  tui.ts     the two entries → dist/opencode-server.js, dist/opencode-tui.js
    hooks/                one file per hook: step, idle, edit, watch, wake
    plugin.ts             one instance per folder: hangs in the hooks, events and tools
    hub.ts                what each part works with; `working` (whose call), `askHub` (a hook's question), `guarded`
    bridge.ts             one child: start, calls, deadline, cancel, end
    children.ts           which child serves a session, and how it is replaced
    registry.ts           K7, K9, the grace, the `wait`
    state.ts              K8 as a pure function
    catalogue.ts tools.ts events.ts opencode.ts
  src/adapters/opencode/  wire.ts (events and answers), sessionId.ts, dispatch.ts, events/, capabilities.ts, install.ts
  src/mcp/opencodeHook.ts
  ```

---

## Phase 0 — Foundations

### `[x]` F0 — Repeatable probe
- **Depends on:** —
- **Files:** `scripts/probe-opencode/` (new, with a README)
- **Steps:** turn the throwaway probe into a script like `scripts/probe-codex/`: scratch XDG folders, a fake model, never
  the user's OpenCode home or hub, and it stops the server it started. It asks everything in the evidence table marked
  "probe". The window part is called over HTTP, as the window calls it. Real windows need a terminal library, which this repo
  doesn't have: with `--windows <folder of node-pty>` the script also drives two, else it says that it skipped them. Also answer:
  1. Does a side thread (`/btw`, a feature flag) have a `parentID`?
  2. Is the `machines` flag (paths like `gpu:/…`) off by default?
  3. Does `session.moved` come when a session changes folder, and do its hooks then run in the destination?
- **Acceptance:** it passes on 2.7.0 in under a minute; O21 and O24 are behind `--slow`. Answers are in the evidence table.
- **Notes:** Done 2027-01-01. 73 facts in 22 to 28 s; with `--slow --windows` 87 facts in 70 s. No row of the table turned out wrong.
  1. No, a side thread has no `parentID` (O28; K10 says what follows). 2. Yes, off by default (O29). 3. Yes and yes (O30), as K9 assumes.
  - Only read in the source, not probed: O19, O22, O26, O27. Nothing was run on macOS or Linux.
  - **For P2 to P6:** `Rig.open(exe, { plugin: null, … })`, then `rig.install(name, folder, config)` with the built plugin.

### `[x]` F1 — Share what isn't Codex-specific
- **Depends on:** —
- **Files:** `src/adapters/codex/{waker,patchPaths,events/editGate}.ts`, `src/adapters/shared/{waiting,wakeText,patchPaths}.ts`,
  `src/core/messages/doorbellWake.ts`, tests
- **Steps:** move `patchPaths.ts` to `shared/` with a dialect for the differences of O10. Split the waker: waiting in the
  slot, planning and claiming a wake, its text, the pause of 10 s and the limit of 3 failures go to `shared/`; running
  `codex queue` stays. `planDoorbellWake` gets an optional lowest message position.
- **Acceptance:** the Codex tests pass unchanged except for import paths; the dialect has a test per difference.
- **Notes:** Done 2027-01-01. `shared/waiting.ts` is used per process: `start(…)` gives a wait whose `next()` returns a claimed wake,
  or `left` and whether another process holds the session (`elsewhere`); `worked` and `failed` keep the limit of 3.
  - A fourth difference of the patch format was found in the source (O10) and is covered: `cat <<'ANYWORD'` around a patch.
  - One difference for Codex: the 10 s after a failed `codex queue` now belong to the session, not to one wait. They used to end
    with the next turn.

### `[x]` F2 — The server serves the plugin
- **Depends on:** —
- **Files:** `src/mcp/{server,opencodeHook}.ts`, `src/adapters/opencode/{wire,sessionId,dispatch,capabilities}.ts`,
  `src/adapters/opencode/events/` (stubs), `src/core/session.ts` and `src/core/agents/register.ts` (errors that name Codex), tests
- **Steps:** K2 to K4. `opencode_hook` is not a `defineTool` tool, like `codex_hook`. `dispatch.ts` joins through `enterThread`
  and hands over to one handler per event. Only `step` and `idle` count as a hook run.
- **Acceptance:** over the real server in a test: a plugin client joins at its first call under the id of K2; a second process for
  the same session takes the row over with its name, task and claims, and the first one's end changes nothing; a `wait`
  doesn't take a live row from another process; an ordinary `opencode` client sees no `opencode_hook` and joins as today; a
  cancelled or late `step` marks nothing; Codex and Claude Code listings are unchanged.
- **Notes:** Done 2027-01-01. The answers are in `wire.ts` (`ANSWERS`). `src/mcp/hookTool.ts` is what both hook tools share,
  `shared/hookRun.ts` what both dispatches do. `step` already gives the digest, because "marks nothing" can't be tested without one;
  `idle`, `edit` and `wait` are stubs (`wait` stays pending until it is cancelled).
  - **For P1:** the child counts a call's age from when it arrives. So a call that waited for its child to start must not be sent when
    half of its 5 s are gone. `open` without an answer means that the hub was busy: ask again.
  - **For P6:** the server drops the answer to a cancelled call. A wake claimed just before the cancel is read must be given back in
    the child; it never reaches the plugin.

## Phase 1 — The plugin

### `[x]` P1 — Children and state
- **Depends on:** F2
- **Files:** `src/plugin/{bridge,registry,state}.ts`, `src/guards/{layering,no-stdout}.test.ts`, tests
- **Steps:**
  - `bridge.ts`: start `node mcp.js` in the session's folder without a console window, without `AGENT_HUB_NAME`; one JSON
    line per message; K4. A dead child is started again at the next need, at most 3 times in 5 minutes. The answer to a cancelled
    `wait` may have crossed the cancel in the pipe: a wake in it is given back with `unwake`, also after an unload.
  - `state.ts` (K8) and `registry.ts` (K7, K9).
  - Guards: what the new layer may import, and no output to stdout from it.
- **Acceptance:** `state.ts` by table: every pair of state and change. With the real `mcp.js`: two sessions in one folder are two
  agents; a reload keeps the child, name and claims; a new build takes them over and the old child ends after its running
  call; one folder's unload doesn't start another folder's grace; two instances asking at once make one child; a hung child
  is replaced after three deadlines; a killed one gives a tool call an error and a hook call nothing; a changed folder replaces the
  child and keeps the name; a closed session with a working subagent keeps its child and claims; a wake that crosses a cancel
  can wake again.
- **Notes:** Done 2027-01-01. Also seen in the real OpenCode (`--only hub`).
  - **After a crash of a child the session keeps its name, but not its claims:** taking over a row whose process is dead sweeps it
    first, as for the other harnesses. A hung one is replaced before it is killed, so it keeps them.
  - **Reviewed by a fresh agent,** five findings, all fixed with a test. The serious one: a child that failed the handshake but went on
    running was asked again at once, for ever, which froze the whole OpenCode server. Now it counts as failed at once, and no
    failed start is repeated by itself within 100 ms (10 s when the hub's file can't be used).
  - **For P3 and P4:** ask with `askHub` (`hub.ts`): it gives up when the child starts too slowly. An `oriented` change goes with a
    `step` that was answered, a `held` one with a hold.
  - **For P5:** `registry.open` and `watched` / `unwatched`; read `reverted` from `instance.facts` when a window makes the record.
    `shared.problem` is the notice.
  - **For P6:** `registry.ts` keeps the `wait` and gives wakes back; `hooks/wake.ts` only has to deliver one. Until it does, it says
    that it failed.

### `[x]` P2 — The plugin itself: tools, instructions, build
- **Depends on:** F0, P1
- **Files:** `src/plugin/server.ts`, `src/plugin/hooks/` (one stub per file), `src/plugin/tui.ts` (stub), `scripts/bundle.ts` and `bundle.test.ts`, tests
- **Steps:**
  - At load, one short-lived child lists the tools and the instructions. The `prompt` hook waits for it at most 3 s (O18).
    If it fails, it is tried again at a later prompt, at most every 30 s, and the user is told.
  - Tools keep their own names and are directly visible (`codemode: false`). A call goes to the root's child with its abort signal.
  - Session events (K9) change the record; `deleted` and `archived` end its child at once.
  - Build: two bundles for Bun, without the shebang line, in `dist/`, and no `node:sqlite` in either. The server bundle leaves
    `./config.json` as an import, which is what makes a changed one reload the plugin (O4).
- **Acceptance:** with a fake OpenCode context and the real `mcp.js`: tools and instructions arrive; a subagent's claim is its parent's
  and its `hub_register` is refused; with two folders loaded each event acts once; a broken `mcp.js` path leaves OpenCode's
  hooks without an error and makes the notice. F0's script with the real bundle: the model is offered the hub tools.
- **Notes:** Done 2027-01-01. In the real OpenCode 2.7.0 the first request of a session's first turn has all 13 tools and the
  instructions; a subagent's claim is its parent's; a moved session keeps its name; a deleted one leaves at once. With a broken path
  a turn goes on as usual.
  - The tools are asked for once per build, not once per folder. The instructions are only added where the model is offered a hub tool.
  - `PluginConfig` (`wire.ts`) is what I1 writes. An unreadable one is thrown at load: OpenCode shows it and keeps the plugin it had.
  - Events are filtered by type in the subscription: OpenCode has one for every piece of text a model writes.

### `[ ]` P3 — Orientation, digest, hold
- **Depends on:** P2
- **Files:** `src/plugin/hooks/{step,idle}.ts`, `src/adapters/opencode/events/{step,idle}.ts`, `src/core/agents/list.ts`,
  `src/cli/commands/agents.ts`, tests
- **Steps:** the shared decisions (`digest.ts`, `orient.ts`, `hold.ts`). Notice a missing hook: a turn that ended as `succeeded`, in
  which the `context` hook ran but the step or the idle hook didn't. The user is told (toast). `hub agents` flags an
  OpenCode session that described its task and had no hook run in 15 minutes, the rule for Claude Code; the hint names
  `hub install opencode`, which also fits a plain MCP entry.
- **Acceptance:** F0's script with the real plugin: a message sent during a turn is in the next model request, once; a waiting
  question holds the turn once, and never a subagent; after a compaction the orientation comes again; a step that missed its
  deadline gets its orientation at the next one; a turn resumed after a server restart is held too. A manual compaction and an interrupt make no notice.
- **Notes:**

### `[ ]` P4 — Edit gate
- **Depends on:** P2, F1
- **Files:** `src/plugin/hooks/edit.ts`, `src/adapters/opencode/events/edit.ts`, tests
- **Steps:** paths from `write`, `edit` and `patch`, relative to the session's folder; `~/` is resolved, and so is `local:` when the flag `machines` is on (O29); a path on
  another machine is let through. With that flag, also find out where relative paths start after a `cd`. A refusal is thrown (K5). A note is added to the edit's own result in `execute.after` (O9),
  so a subagent sees its own.
- **Acceptance:** F0's script: a claimed file isn't written by any of the three tools or from Code Mode, and the model gets our
  text; the claim holder's own subagent may edit it; a dead child lets the edit through.
- **Notes:**

### `[ ]` P5 — Presence
- **Depends on:** P2
- **Files:** `src/plugin/tui.ts`, `src/plugin/hooks/watch.ts`, tests
- **Steps:** `tui.ts` looks at the route and the tabs once a second, and keeps one `watch` call per folder with its open sessions
  (a subagent's or side thread's session counts for its root): again after 50 s, on a change, and every 2 s while the RPC is unavailable
  (O16, O21). A call names its window by a random id, and a newer one from the same window replaces the older. A window is gone
  5 s after its last call ended, however it ended, so a change of tabs doesn't count as closing. Children for many
  tabs start one after another.
- **Acceptance:** over HTTP with F0's script: a watched session is on the hub, leaves about 60 s after its last watch, stays while a
  second window watches it or a subagent works, doesn't lose its `wait` when the window sends a new list, and is still there, with its claims, after its folder was unloaded and loaded again. `tui.ts`
  with a fake context: one call per folder, renewal, retry, the toast. Real windows: V1.
- **Notes:**

### `[ ]` P6 — Idle wake
- **Depends on:** F1, P3, P5
- **Files:** `src/plugin/hooks/wake.ts`, `src/adapters/opencode/events/wait.ts`, tests
- **Steps:** K8 says when a `wait` is pending; `session.execution.*` sets `lastEnd` (`succeeded` is `normal`). What wakes, and how
  often, is the doorbell's rule. An answer goes to `session.synthetic` of the instance that is loaded now. If that fails, a
  revert is staged, or the `wait` was cancelled meanwhile: `unwake`, and the pause and limit from F1.
- **Acceptance:** F0's script: a question starts a turn in an idle open session, once; also after a held turn, after a reload, and after
  the folder was unloaded; none when no window has it open, after an interrupt, for a message older than its opening,
  or with `--no-doorbell`. With a fake context: after a failing `synthetic` the message wakes again, and three failures end it. The
  level is `idle-wake` only while it waits.
- **Notes:**

## Phase 2 — Install

### `[ ]` I1 — `hub install opencode` / `hub uninstall opencode`
- **Depends on:** P2
- **Files:** `src/cli/install/opencode/`, `src/cli/commands/{install,status}.ts`, `src/cli/install/{deps,chooseNode}.ts`,
  `src/adapters/opencode/install.ts`, `package.json` (`update:live`), tests
- **Steps:** options `--node`, `--no-doorbell`, `--update`, `--dry-run`. There is no `--no-allow` (O19). It writes `config.json` (`node`,
  `mcp`, `wake`, `build`), `tui.js` and `server.js` to `plugins/agent-hub/` in the config folder (O26), each beside its target and
  then renamed. `build` covers `mcp.js` and both bundles, and `server.js` imports `config.json`, so a rebuilt hub reloads the
  plugin in a running server (O4). Refuse: an `opencode` older than 2.7.0, and a folder of that name that isn't ours. Without an
  `opencode` on PATH install only if the config folder exists. Warn when `opencode.json(c)` also starts our `mcp.js`. Uninstall
  removes our three files, and the folder when it is empty then.
- **Acceptance:** tests with a fake home for each refusal and warning; install again changes no byte; `--update` keeps the choices and
  does nothing without an install; uninstall leaves other files. Against the real 2.7.0 with a scratch home: a running server loads
  the plugin, takes over to a new build and unloads it, each without a restart. Checked with OpenCode 1.18.33 in a scratch
  home that it starts with the folder there.
- **Notes:**

## Phase 3 — Live check and docs

### `[ ]` V1 — Real sessions (human gate)
- **Depends on:** P3–P6, I1
- **Steps:** with the user, in real windows beside Claude Code and Codex: join and names, a question and an answer each way, a
  refused edit, a held turn end, a wake, several tabs, `/new`, closing a tab and a window, `npm run update:live` with windows
  open, `--no-doorbell`, uninstall and install again.
- **Acceptance:** each seen by the user and in the hub's file; findings in Notes.
- **Notes:**

### `[ ]` D1 — Documentation
- **Depends on:** V1
- **Files:** `docs/opencode-adapter.md` (new), `docs/design.md`, `docs/development.md`, `AGENTS.md`, `README.md`,
  `src/adapters/README.md`, `docs/codex-adapter.md` (shared waiting)
- **Steps:** "how it works now" with `wiki-doc`; the new layer and the second hook tool in `AGENTS.md`; `related:` both ways.
- **Acceptance:** doc created, links both ways.
- **Notes:**

---

## Review notes

- **Pass 1, 2027-01-01:** four fresh reviewers, two angles each, 42 findings, about 25 distinct. Those that shaped the design were
  re-read in the code or probed before folding in. What changed:
  - A session could not be woken after a held turn, after it was reopened, or after its folder was unloaded or the plugin reloaded
    (all four). Waking was tied to one event. Now it follows from kept state (K8), and `wait` carries `held`.
  - Every folder's plugin would have acted on every session's events (three of four). Now K9.
  - A subagent's turn end would have been held with its parent's questions and would have started the parent's wait. Now K10.
  - An update during a long tool call would have released the claims; a rebuilt `mcp.js` would not have reached running sessions.
    Now K7 and `build` in I1.
  - "The user is told" had no mechanism: the flag would never have shown. Now the toast, and an exact rule in P3.
  - The patch format isn't quite Codex's: a patch with an environment line would have passed the gate (probed).
  - K4's deadline contradicted `wait`; a hung child was never replaced; a failing wake could loop.
  - Restored tabs started no child, against decision 2. They do now.
  - Tasks that were called parallel shared a file; P1 was too big; tests needed windows a script can't drive.
  - Not folded in: two rows of evidence were doubted (O4, O12) because their scripts were gone. They had been run; F0 repeats them.
- **Pass 2, 2027-01-01:** one fresh reviewer on the revised plan, 8 findings, all folded in, none against the design: a subagent
  working after its parent's turn would have lost the parent's claims (now `busy`); a missed move left a child in the old repo;
  `start` and `floor` had no owner; a resumed turn has no first step; a wake could be lost when it crossed a cancel; the renewed
  `open` was dropped as not needed; a change of tabs looked like a closed window; a missing stub. The author re-read these
  edits; no outside review followed them.
- **Verdict:** ready for coding. F0 has answered its open questions; none changed the architecture.

## Risk register

- **OpenCode moves fast,** and the step and idle hooks are experimental (O8). F0's script re-checks a version; P3 notices a hook
  that no longer runs. Without the idle hook a waiting question still wakes the session a moment after its turn.
- **A fault in the plugin hits every window.** It runs in the shared server. So it is small, holds no database (K1), has a
  deadline on every call (K4) and throws only refusals (K5).
- **Memory:** 25 MB private per open session, tabs included. Twenty tabs are 500 MB. V1 looks at this.
- **Sessions without a terminal window** (desktop or web app, editor) have no window part, so they are on the hub only
  while they work and about a minute after, and are never woken. Accepted for now.
- **One session open in two OpenCode servers** (`--standalone` beside the background one): the last to work holds the row. When
  that one ends, the claims are released, and the other is back on the hub at its next turn or hub call. Accepted.

## Not in this plan

- **Names.** A session has a default name until the agent picks one, as in Codex. Following titles typed by the user needs a
  way to tell them from generated ones (O22); the `title` hook may give one.
- OpenCode 1.x. Edits by shell commands, as with the other two, and by `generate_image` and OpenCode's worktree tools.

## Definition of done

- [ ] V1 passed with the user.
- [ ] Claude Code's and Codex's fixtures and expected outputs are unchanged.
- [ ] Reference doc created (via `wiki-doc`) and `related:`-linked.
- [ ] `npm run ts-check` and `npm test` green.
