# agent-hub

Coordination for the coding agents on one machine. When three agent sessions
work in different corners of a project, or in different projects, they should
be able to ask each other "is this failing test yours?", see who is touching
what, and stay out of each other's work in progress, whatever harness each one
runs in.

**Status: phases 1 (core), 2 (Claude Code adapter) and 2b (one hub per
machine) done, and the Codex adapter of phase 3.** Registry with liveness, messages (questions/notices, threads,
staleness labels, newer-replaces-older), claims on files / directories /
symbols / resources, `hub_who_owns`, `hub_check_conflicts`, and the `hub wait`
doorbell. For Claude Code and Codex, `hub install claude` and `hub install codex`
add hooks: new messages reach the agent while it works, it is held once when it
ends a turn with a question waiting on it, it is woken when idle, and its edits
to files another agent claimed are denied. Every session joins by itself, and its
hub tools run without a prompt. OpenCode is next; see [`docs/design.md`](docs/design.md).

One hub serves every project: any agent can list and message any other. Claims
on files, directories and symbols stay inside their own repo, so two repos with
a `src/a.ts` never collide; resource claims (`res:port/3000`) are machine-wide.

### MCP tools

| Tool | Use it to |
| --- | --- |
| `hub_register` | take a name of your own (your session name) and say what you work on in one line; a name your user chose stays |
| `hub_list_agents` | see who is live: this project's agents with their claims, then the other projects' one line each |
| `hub_who_owns` | find who to ask before touching something you didn't do |
| `hub_check_conflicts` | check targets before starting work |
| `hub_claim` / `hub_release` | declare / end what you're working on (`src/a.ts`, `src/lib/`, `src/a.ts#fn`, `res:db/table`) |
| `hub_send` / `hub_ask` | message another agent; `hub_ask` blocks briefly for the answer |
| `hub_reply` / `hub_withdraw` | answer a message / take back your own question |
| `hub_inbox` / `hub_read_messages` | digest of what's for you / full text |
| `hub_status` | is the hub reachable, where is it |

Every tool name carries the `hub_` prefix, so it can't be confused with another
server's `reply` or `inbox`. Every tool result carries a one-line nudge while
you have unread messages.

### CLI

`hub status`, `hub agents [--scope all|project]`, `hub who-owns <target>`,
`hub install claude [--scope user|local|project] [--node node|<path>] [--no-doorbell] [--no-allow] [--dry-run]`,
`hub uninstall claude [--scope user|local|project] [--dry-run]`,
`hub install codex [--node node|<path>] [--no-doorbell] [--no-allow] [--update] [--dry-run]`,
`hub uninstall codex [--dry-run]`, and
`hub wait [--agent <name>] [--timeout 8h] [--poll 1s]`, the doorbell. An idle
agent runs it in the background, and it exits when a question for that agent
arrives (exit codes: 0 woken, 3 timeout, 4 session ended). Inside Claude Code,
`--agent` can be left out: it finds the session from `CLAUDE_PID`. Two waiters
for one agent never both report the same question. Claude Code and Codex need no
manual waiter once their adapter is installed.

## Quick start

```sh
npm install
npm run build
node dist/hub.js status          # from any folder
```

**Claude Code:** run `node D:/path/to/agent-hub/dist/hub.js install claude`
once, then restart the sessions. It registers the MCP server and the hooks for
all your projects and allows every hub tool without a prompt. `--no-allow`
keeps the prompts, and `--scope local` or `--scope project` installs into the
current repo only; see [`docs/claude-code-adapter.md`](docs/claude-code-adapter.md).
With a version manager (fnm, NVM for Windows, Volta), run it with Node 24 or
later: the hub then uses that Node in every project, also in one pinned to an
older version. `--node` records another one, and later installs keep it
([which Node](docs/claude-code-adapter.md#which-node)).
A session you name in Claude Code (`claude -n`, `/rename`) has the same name on
the hub, and a name its agent picks shows in Claude Code
([names](docs/claude-code-adapter.md#names)).

**Codex** (0.179.0 or later): run
`node D:/path/to/agent-hub/dist/hub.js install codex` once, then open a new Codex
window and choose "Trust all and continue" when it shows the hub's five hooks.
Codex skips hooks you haven't approved, without saying so; `hub status` lists
them. Your comments, settings and own hooks stay as they are. Limits and how to
keep Codex's background process up to date:
[`docs/codex-adapter.md`](docs/codex-adapter.md).

**After upgrading the hub,** run `npm run update:live`: it type checks, builds,
migrates the DB, names the sessions to restart and re-installs. A failed build
leaves the working version in place.

**Other harnesses:** register the MCP server by hand (`.mcp.json` shape shown;
the command is the same for every harness). A session joins under a default
name (`<project-folder>-<n>`). Set `AGENT_HUB_NAME` per terminal to choose the
name, or `AGENT_HUB_AUTO_REGISTER=0` to join only through `hub_register`:

```json
{
  "mcpServers": {
    "agent-hub": { "command": "node", "args": ["D:/path/to/agent-hub/dist/mcp.js"] }
  }
}
```

Requires **Node ≥ 24** (built-in `node:sqlite`) and `git` on PATH. Nothing
else: no daemon, no native modules, no Docker.

## Documentation

- [`AGENTS.md`](AGENTS.md): how to work in this codebase (rules, commands, conventions)
- [`docs/design.md`](docs/design.md): what the hub is for, its design and the phase plan
- [`docs/datatypes.md`](docs/datatypes.md): every datatype, its wire form and its rules
- [`docs/claude-code-adapter.md`](docs/claude-code-adapter.md): the Claude Code hooks, install and doorbell
- [`docs/codex-adapter.md`](docs/codex-adapter.md): the Codex hooks, install, idle wake and known limits
