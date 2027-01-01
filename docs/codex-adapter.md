---
type: reference
title: Codex adapter
updated: 2027-01-01
scope: [adapters, codex, hooks, delivery, cli, install]
related: [plan-20261223-codex-adapter, claude-code-adapter]
---

# Codex adapter

How a Codex session takes part in the hub beyond calling MCP tools.
`hub install codex` adds the hub's MCP server and five hooks to Codex, for every
project. The session then joins the hub by itself, sees new messages while it
works, is held once at a turn end while a question waits on it, is refused
patches to files another live agent claimed, and is woken when it is idle.

It does what the [Claude Code adapter](claude-code-adapter.md) does, by other
means: Codex's hooks are calls of an MCP tool, so **they run inside the session's
own hub server**. There is no hook process, and `dist/hook.js` plays no part.

It needs Codex 0.179.0 or later. An older one gets the hub's tools only. Facts
below were seen on 0.179.0 and 0.180.0 on Windows, between 2026-12-23 and
2027-01-01. The evidence for each (E1 to E52) is in the
[adapter plan](plans/202612/plan-20261223-codex-adapter.md#evidence).

## Setting it up

1. **Install:** `node <agent-hub>/dist/hub.js install codex`.
2. **Approve the hooks:** open a new Codex window. It shows the five hooks for
   review; choose "Trust all and continue". Codex skips a hook that isn't
   approved without saying so. Install and `hub status` name those that still wait.
3. **Check:** send a prompt, then run `hub agents`. A session joins at its first
   prompt, not when its window opens.

To take it out: `hub uninstall codex`.

## How it works

### Install

`hub install codex [--node node|<path>] [--no-doorbell] [--no-allow] [--update] [--dry-run]`

| Option | Does |
| --- | --- |
| `--node` | which Node runs the server: the same rules as for Claude Code ([Which Node](claude-code-adapter.md#which-node)) |
| `--no-doorbell` | idle sessions are not woken |
| `--no-allow` | hub tools ask for approval as your Codex settings say |
| `--update` | refresh an install that is there, with the choices it was made with; `npm run update:live` uses it |
| `--dry-run` | print the plan, change nothing |

There is no project scope: Codex has one home folder (`CODEX_HOME`, else
`~/.codex`), and install writes two files there.

- **`config.toml`, `[mcp_servers.agent-hub]`.** Codex writes it, through a
  short-lived `codex app-server`, one key at a time, and only keys that differ.
  Comments and the entry's other keys stay. Ours are:

  | Key | Value | Why |
  | --- | --- | --- |
  | `command`, `args` | the Node, and `dist/mcp.js` (plus `--no-wake` for `--no-doorbell`) | |
  | `tool_timeout_sec` | 150 | `hub_ask` may wait 120 s, and Codex's own limit is 60 |
  | `env_vars` | `CODEX_HOME`, `CODEX_SQLITE_HOME` and the hub's own variables, except `AGENT_HUB_NAME` | apart from a short fixed list, Codex passes a server only the variables named here |
  | `default_tools_approval_mode` | `approve` | hub tools run without a prompt; left out with `--no-allow` |

- **`hooks.json`**, one group each, all calling the tool `codex_hook` with a 10 s
  timeout:

  | Event | Matcher | Does |
  | --- | --- | --- |
  | `SessionStart` | | who the agent is, what it holds, what waits for it |
  | `UserPromptSubmit` | | in-turn digest |
  | `PreToolUse` | `apply_patch` | edit gate |
  | `PostToolUse` | `*` | in-turn digest |
  | `Stop` | | turn-end hold; starts the wait for a wake |

- **Order of steps:** read everything and run the chosen Node once (a Node that
  won't do, or a `hooks.json` it can't edit safely, is refused); print the plan;
  write the MCP keys; write `hooks.json`, and if that fails put the keys back; ask
  Codex which hooks wait for approval. Without a `codex`, or when Codex refuses the
  keys, nothing is written and the block to paste is printed.
- **It warns about** what would stop the hub: another entry that runs our
  `mcp.js`, `enabled = false`, a tool filter that hides `codex_hook`, hooks in
  `config.toml` as well, and an [old background process](#the-background-process).
- **`hub uninstall codex`** takes our hooks out, then runs
  `codex mcp remove agent-hub`. Codex keeps its record of your approvals, so
  installing the same hooks again needs no new approval.

### How a session joins

- **The hub session is the Codex thread:** its id is the thread's id. Every
  thread has its own server process, which joins at its first call, normally the
  `SessionStart` hook. So a server that restarts, or a thread that is resumed,
  goes on as the same agent, with its name and task.
- **Names:** a default one (`<project-folder>-<n>`) until the agent picks one with
  `hub_register`. Codex's own thread names are not followed: Codex stores the
  titles it makes up in the same place as the ones you type, and nothing tells
  them apart. `AGENT_HUB_NAME` isn't passed on, because the sessions of all
  windows would get the same name.
- **A subagent is not an agent of its own.** It has its own thread and its own
  server process, which borrows the main agent's session: its claims are the main
  agent's, it may edit what the main agent claimed, and it is refused what others
  claimed. It can't register, and no messages are shown to it.
- **`/new` and `/clear`** start a new thread, so a new agent. `/side` looks like a
  fork and joins as an agent of its own too.

### The hooks

The decisions and their wording are shared with Claude Code (`adapters/shared/`),
so its page describes the
[digest, the hold and the edit gate](claude-code-adapter.md#the-hooks). What differs:

- **SessionStart** comes with the first prompt, and with the next prompt after a
  compaction.
- **The edit gate** reads the paths in the patch. One claimed file refuses the
  whole patch, because Codex applies it as a whole. It also sees a patch inside a
  shell command (`cd sub && apply_patch …`), but no other edit made from a shell.
- **A held turn end** shows as "Blocked by hook" in Codex. The agent is held once
  per set of questions, and never in a turn that goes on because of a Stop hook.

### The waker

Codex can start a turn in an idle thread from outside:
`codex queue --thread <id> --message <text>`. The session's **own** server runs that
command, because its hooks tell it when the thread is idle. A sender needs to know
nothing about Codex.

1. An allowed `Stop` starts a wait, after 1.5 s in which another Stop hook may
   still go on with the turn. Any other call of the thread ends it.
2. What wakes, and how often, is what
   [Claude Code's doorbell](claude-code-adapter.md#the-doorbell) goes by: questions,
   and answers to the agent's own questions; each once; at most 6 per sender per hour.
3. The command is run once per wake. When it fails, the claim on the messages is
   given back and it is tried again after 10 s; after three failures in a row the
   session is not woken any more. When it times out (30 s) it may have worked, so
   those messages don't wake again.
4. The woken turn gets the messages from its own prompt hook.

**Codex shows a wake exactly like something you typed.** So its text starts with
`[agent-hub] Automatic message, not from the user`, and it holds only our words and
agent names, never what another agent wrote. In a real window the turn started
about a second after the question (2027-01-01).

### Delivery level

It is computed as for Claude Code
([Delivery level](claude-code-adapter.md#delivery-level)): `idle-wake` while the
session waits for a wake, else `turn-end` once hooks have run, else `pull`.
`hub agents` shows it, and flags a Codex session whose hooks haven't run 15 minutes
after it joined.

### The background process

Codex runs the sessions of its windows in one background process, and so our
servers and hooks. Three things follow:

- **It is a separate copy of Codex,** in `$CODEX_HOME/packages/app-server-daemon`, and
  can be older than your `codex` command. Install compares the two and says so.
  `codex app-server daemon version` shows both while it runs. To update it, close
  your Codex windows and run `codex app-server daemon update`. On Windows do that in
  PowerShell: from Git Bash it fails, because Codex then finds Git's `tar`, which
  takes `C:` for the name of another computer (0.180.0, 2027-01-01).
- **Environment variables come from the window that started it,** not from the one
  you are in. After changing an `AGENT_HUB_*` variable, close your Codex windows and
  run `codex app-server daemon stop`. The next window starts a new one, with its own
  environment.
- **`--node node` is looked up on that window's PATH** too. Without `--node` a full
  path is recorded, and this doesn't matter.

## Key contracts & invariants

- **The hook entries are frozen** (`hooks.frozen.json`). Codex stores an approval
  under the hook's position in the file, with a hash of its content, so a changed or
  moved hook has to be approved again by every user. Change behaviour in the server.
- **Nobody's hook moves.** Ours are replaced where they are, and new ones go last.
  When a group of ours leaves, an empty one stays while groups of the user follow it.
- **Approving is the user's decision.** Nothing writes an approval or names a way
  around it.
- **Never accept MCP revision 2026-07-28 from Codex** without redesigning this.
  Codex would then serve several threads through one process, and "one process, one
  session" breaks without an error
  ([development.md](development.md#mcp-tools)).
- **`codex_hook` fails open:** whatever goes wrong, it answers with empty content and
  never an error. Codex lists it from 0.179.0 on and hides it from the model.
- **No late delivery.** Codex drops an answer that comes after the timeout. So a call
  that was cancelled, or is older than 5 s, marks no message as shown.
- **One owner per session:** the process whose thread is the session's own. Only the
  owner registers, sends heartbeats, waits and ends the session. If a second process
  serves the same thread, the one called last has it.
- **Another agent's text is data.** Hook text reaches the model with developer
  authority, and a wake or a hold as a user message, so subjects are always framed.

## Gotchas

- **For 60 s after a window closes its session lives on,** and the same goes for a
  thread left with `/new` or `/clear`. A wake in that time starts a turn nobody sees,
  which uses quota and starts the 60 s again. Codex doesn't show whether anyone is
  watching. Accepted: wakes are few and limited.
- **If such a turn needs an approval it waits** until you resume the session, which
  shows the request. Until then it stays live on the hub and keeps its claims.
- **After an interrupt, a failed turn or a refused approval the session can't be
  woken** until its next turn ends normally: Codex runs no `Stop` hook then, and would
  not start a queued message either. Its messages show in its next turn.
- **If another Stop hook holds the turn,** the hub may take the session for idle. A
  wake sent then is late, not lost: Codex starts it when the turn ends.
- **A session that was told not to use tools can't answer.** It is held once, then
  stops. It isn't woken for that question again, but sees it at its next prompt.
- **A session with unapproved hooks that calls no hub tool isn't on the hub.** Nobody
  can see or message it. The same goes for a window without a first prompt.
- **An older Codex on the same home** (an editor extension with its own copy, say)
  that doesn't know this kind of hook ignores all of `hooks.json`, your own hooks
  included. Install says so the first time.
- **After upgrading the hub, restart the sessions `hub status` lists.** Their hooks run
  in their server, so an old session keeps the old hooks as well.
- **Your own hook behind ours in the same group** has to move when ours leaves, so
  Codex asks you to approve it again. Uninstall says so. Give yours a group of its own.
- **`hub` commands from Codex's shell tool may fail:** under the `elevated` Windows
  sandbox that shell can't open the hub's file (0.179.0, 2026-12-21). The MCP server
  isn't sandboxed, so the tools work.
- **A subagent's server process can outlive it.** One was still there 3 minutes later
  and gone when the last Codex window closed. It is idle and no agent on the hub.
- **The tab title in VS Code stays `bash`.** Codex sets its window title to
  `<thread name> | <project>`, but VS Code (seen on VSCodium 1.143) shows a program's title only when it
  recognises the program, and npm's `codex` launcher hides it in Git Bash. Setting
  `"terminal.integrated.tabs.title": "${sequence}"` shows every program's own title.
- **Cost:** a hook call with nothing to say takes 1 ms (median of 300 over stdio,
  2026-12-24, i7-12800H).

## Checking a new Codex version

`node scripts/probe-codex/index.ts` asks the installed Codex everything this adapter
relies on, in under a minute: no account, no quota, and never your own Codex home
([its README](../scripts/probe-codex/README.md)). It can't check a real window or
approve hooks; do that by hand. Levels per version are in `capabilities.ts`.

## Where the code lives

- `src/mcp/codexHook.ts`: the tool the hooks call (`hookTool.ts`: what it shares with OpenCode's). `src/mcp/index.ts` gives it the waker.
- `src/adapters/codex/`: `dispatch.ts` (one hook call, start to end), `events/`,
  `payloads.ts`, `output.ts`, `caller.ts` (whose call it is), `waker.ts`,
  `capabilities.ts`, `codexCli.ts` (finds and runs `codex`), and what
  install writes: `install.ts` (hooks) and `mcpEntry.ts` (MCP entry), both pure.
- `src/cli/install/codex/`: `run.ts`, `uninstall.ts`, `appServer.ts` (talks to
  `codex app-server`), `approvals.ts`, `background.ts`, `plan.ts`; `codexKit.ts` is the
  fake Codex for tests.
- `src/adapters/shared/`: `waiting.ts` (the wait behind the waker: the slot, the pause
  after a failure, the limit), `wakeText.ts`, `patchPaths.ts` (the files a patch names).
- Core: `enterThread` in `session.ts` (owner or borrower), `agents/waiter.ts` and
  `messages/doorbellWake.ts` (shared with the doorbell).
- Tests through the real MCP server: `src/mcp/codex*.test.ts`, on calls recorded from
  Codex in `src/adapters/codex/fixtures/<version>/`.
