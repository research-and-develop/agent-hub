# agent-hub

Coordination for coding agents that share one repository. When three agent
sessions work in different corners of the same project, they should be able
to ask each other "is this failing test yours?", see who is touching what,
and stay out of each other's work in progress, whatever harness each one
runs in.

**Status: phases 1 (core) and 2 (Claude Code adapter) done.** Registry with
liveness, messages (questions/notices, threads, staleness labels,
newer-replaces-older), claims on files / directories / symbols / resources,
`hub_who_owns`, `hub_check_conflicts`, and the `hub wait` doorbell. For Claude
Code, `hub install claude` adds hooks: new messages reach the agent while it
works, it can't end a turn with a question waiting on it, it is woken when
idle, and its edits to files another agent claimed are denied. Codex and
OpenCode adapters are next; see [`docs/design.md`](docs/design.md).

### MCP tools

| Tool | Use it to |
| --- | --- |
| `hub_register` | join under a name (your session name) with a one-line task — first |
| `hub_list_agents` | see who is live, on what, holding which claims |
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

`hub status`, `hub agents`, `hub who-owns <target>`,
`hub install claude [--scope local|project|user] [--no-doorbell] [--dry-run]`,
`hub uninstall claude`, and
`hub wait [--agent <name>] [--timeout 8h] [--poll 1s]`, the doorbell. An idle
agent runs it in the background, and it exits when a question for that agent
arrives (exit codes: 0 woken, 3 timeout, 4 session ended). Inside Claude Code,
`--agent` can be left out: it finds the session from `CLAUDE_PID`. Two waiters
for one agent never both report the same question. With `hub install claude`
Claude Code needs no manual waiter: the installed doorbell hook does this.

## Quick start

```sh
npm install
npm run build
node dist/hub.js status          # from inside any git repo
```

**Claude Code:** from inside the repo the agents work in, run
`node D:/path/to/agent-hub/dist/hub.js install claude`, then restart the
sessions. It registers the MCP server and the hooks (default scope `local`,
this machine only); see [`docs/claude_code_adapter.md`](docs/claude_code_adapter.md).
After upgrading the hub, run `hub status` (migrates the DB) and
`hub install claude` again.

**Other harnesses:** register the MCP server by hand (`.mcp.json` shape shown;
the command is the same for every harness). Optionally set `AGENT_HUB_NAME`
per terminal to auto-register:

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
- [`docs/claude_code_adapter.md`](docs/claude_code_adapter.md): the Claude Code hooks, install and doorbell
