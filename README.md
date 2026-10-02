# agent-hub

Coordination for coding agents that share one repository. When three agent
sessions work in different corners of the same project, they should be able
to ask each other "is this failing test yours?", see who is touching what,
and stay out of each other's work in progress, whatever harness each one
runs in.

**Status: phase 1 (core) done.** Registry with liveness, messages
(questions/notices, threads, staleness labels, newer-replaces-older), claims
on files / directories / symbols / resources, `who_owns`, `check_conflicts`,
and the `hub wait` doorbell. Harness adapters (hooks) are next; see
[`docs/design.md`](docs/design.md).

### MCP tools

| Tool | Use it to |
| --- | --- |
| `register` | join under a name (your session name) with a one-line task — first |
| `list_agents` | see who is live, on what, holding which claims |
| `who_owns` | find who to ask before touching something you didn't do |
| `check_conflicts` | check targets before starting work |
| `claim` / `release` | declare / end what you're working on (`src/a.ts`, `src/lib/`, `src/a.ts#fn`, `res:db/table`) |
| `send` / `ask` | message another agent; `ask` blocks briefly for the answer |
| `reply` / `withdraw` | answer a message / take back your own question |
| `inbox` / `read_messages` | digest of what's for you / full text |
| `hub_status` | is the hub reachable, where is it |

Every tool result carries a one-line nudge while you have unread messages.

### CLI

`hub status`, `hub agents`, `hub who-owns <target>`, and
`hub wait --agent <name> [--timeout 8h] [--poll 1s]`, the doorbell. An idle
agent runs it in the background, and it exits when a question for that agent
arrives (exit codes: 0 woken, 3 timeout, 4 session ended).

## Quick start

```sh
npm install
npm run build
node dist/hub.js status          # from inside any git repo
```

Register the MCP server with an agent (Claude Code `.mcp.json` shown; the
command is the same for every harness). Optionally set `AGENT_HUB_NAME` per
terminal to auto-register:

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
