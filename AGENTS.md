# agent-hub — agent instructions

A local coordination hub for the coding agents (Claude Code, Codex, OpenCode,
Gemini CLI, Hermes) **on one machine**, in any project: a registry of who is
active, messages between agents, claims on files / symbols / shared
resources, and `hub_who_owns`. Design, rationale and phase plan:
[`docs/design.md`](docs/design.md).

This file holds only what every task needs. The detail is in `docs/`.

## Finding things

- Search first, then read only the lines you need. For a long doc, list its
  headings (`grep -n '^#'`) and read one section.
- Why something is the way it is: [`docs/design.md`](docs/design.md)
  ("Phase 1 decisions" covers sessions, liveness, claims, waking).

## Read before you act

**Before an action in this table, open what it names, every time, even for a
small change.** Its rules are not repeated here. Already read it in this
session? No need to read it again.

| Before you… | Read |
| --- | --- |
| add or change a datatype, codec or tool input schema | [`datatypes`](docs/datatypes.md) |
| change the DB schema | [`development`](docs/development.md#schema-migrations) |
| add or change an MCP tool, or the server instructions | [`development`](docs/development.md#mcp-tools) |
| add a hook, an adapter or a CLI command | [`development`](docs/development.md#hooks-and-cli-commands); [`adapters`](src/adapters/README.md) |
| change a Claude Code hook, `hub install claude` or the doorbell | [`claude-code-adapter`](docs/claude-code-adapter.md) |
| change a Codex hook, `hub install codex` or the waker | [`codex-adapter`](docs/codex-adapter.md) |
| add, bump or remove a dependency (vite above all) | [`development`](docs/development.md#dependencies) |
| write or change a test | [`development`](docs/development.md#testing) |
| rebuild or update the installed hub | [`development`](docs/development.md#updating-the-live-hub) |
| add, rename or remove an env var | [`development`](docs/development.md#environment-variables) |
| write a plan, an audit or a reference doc | skills `wiki-plan`, `wiki-audit`, `wiki-doc`; [`wiki-conventions`](docs/wiki-conventions.md) |
| add or change a project skill | [`wiki-conventions`](docs/wiki-conventions.md#skills): edit `.agents/skills/` only |

## Architecture

One SQLite file per machine: `%LOCALAPPDATA%\agent-hub\hub.db` on Windows,
`~/.agent-hub/hub.db` elsewhere (`AGENT_HUB_DB` overrides). **No daemon:** every
agent starts its own stdio MCP server process; all of them open the same file
(WAL + busy timeout). An agent's **project** is its repo's git common dir, null
outside a repo. Messages cross projects; file, dir and symbol claims never do;
resource claims (`res:`) are machine-wide.

```
src/core/      harness-agnostic domain, fully unit-tested:
  z/             the schema library the datatypes are built with
  schemas/       the datatypes (docs/datatypes.md)
  db/            open, migrate, rows (decoders), tx, poll (data_version waits)
  location.ts    where the machine's hub file is; project.ts: which repo a session is in
  agents/        register, names (chosen, default, former; title.ts: the one in the CLI), heartbeat,
                 liveness + sweep, list, prune
  claims/        overlap (pure), claim/release, who_owns/check_conflicts
  messages/      send/reply/withdraw, ask, inbox digest, read, staleness (pure), wake
  session.ts     requireSession — the caller's own registration
src/mcp/       MCP server: defineTool() + one file per tool in tools/, protocol/ (JSON-RPC over
               stdio, tools only), runtime (heartbeat timer)
src/cli/       `hub` CLI: main() dispatcher + one file per command in commands/
src/adapters/  per-harness adapters: claude/ (payloads, dispatch, output, events/), codex/,
               shared/; see its README
src/plugin/    runs inside OpenCode's server (dist/opencode-server.js, dist/opencode-tui.js): one hub
               process per session, its tools and hooks passed through; never opens the hub's file
src/hook/      entry of dist/hook.js: stdin → adapter → one JSON object or nothing, exit 0
               (the doorbell alone exits 2 with its wake text on stderr)
src/guards/    repo-wide rules as tests (this repo has no linter)
scripts/       build (esbuild bundle → dist/mcp.js, dist/hub.js, dist/hook.js, the plugin), bench-hook
```

## Commands

- Build: `npm run build` (`dist/` is live for every open session) · Build, migrate and
  re-install: `npm run update:live` · Type check: `npm run ts-check` · Tests: `npm test`
- Run: `node dist/mcp.js` (stdio MCP server, one per agent session) ·
  `node dist/hub.js status | agents [--scope all|project] | who-owns <target> | wait [--agent <name>] |
  install claude [--scope user|local|project] [--node node|<path>] [--no-doorbell] [--no-allow] [--dry-run] |
  install codex [--node node|<path>] [--no-doorbell] [--no-allow] [--update] [--dry-run] |
  uninstall claude [--scope user|local|project] [--dry-run] | uninstall codex [--dry-run]`
- Use **npm**, never pnpm/yarn.

Both gates (ts-check + tests) must be green before work is done. `ts-check`
is deliberately non-incremental — a stale build-info can report green over
real errors.

## Rules that always apply

- **stdout is a protocol channel.** It is the MCP transport (`dist/mcp.js`)
  and the hook JSON contract (`dist/hook.js`). Never `console.*` or
  `process.stdout` in core/mcp/adapters/hook — log via `core/log.ts` (stderr);
  CLI commands write through `CliIo`, hooks through `src/hook/io.ts`, the MCP
  server through `src/mcp/protocol/stdio.ts`. Guard: `no-stdout.test.ts`. A stray
  line fails only inside a real agent, never in a unit test.
- **Layering:** no layer imports a package. `core` imports only `node:*`;
  `adapters` only core; `mcp` adds adapters; `cli` and `hook` add adapters and
  must **never** import `mcp` — `dist/hook.js` runs on every agent tool call
  and `dist/hub.js` in the background, so both stay small. `plugin` may import
  only what `PLUGIN_MAY` lists. Guard: `layering.test.ts`.
- **Every important value is a datatype from `src/core/schemas`**, parsed at
  every boundary (tool args, argv, hook payloads, git output, SQLite rows).
  No `as <Brand>` casts (mint with `Schema.parse`), no ad-hoc `z.string()` in
  tools/commands. Guard: `datatypes.test.ts`.
- **Every tool goes through `defineTool`** and is listed in `tools/index.ts`.
  It turns `HubError` into `CODE: message` and never echoes an unexpected
  error's raw text to the client. Two exceptions: `codex_hook` and
  `opencode_hook` (`src/mcp/hookTool.ts`), which hooks call and no agent sees.
- **Inside `withImmediateTx`, a refusal after a write must THROW.** The
  callback's return commits; only a throw rolls back. Prefer checking first
  and writing after the last refusal (`claimTarget` does).
- **Never spawn git (or do anything slow) inside a write transaction** — it
  holds the hub-wide write lock and every other agent queues behind it.
  Resolve git facts before `withImmediateTx` (see `sendMessage`).
- **No nested transactions.** `requireSession` and `sweepDeadSessions` may
  write; call them BEFORE opening `withImmediateTx`, never inside it.
- **Sweep before you read who is alive.** Any read of live agents/claims
  calls `sweepDeadSessions(ctx)` first; there is no janitor process.
- **Two null projects are never the same project.** Compare with
  `sameProject` (SQL: `=`, never `IS`), and filter every path-claim read by
  project, or agents in unrelated folders share claims.
- **Foreign ids are NOT_FOUND.** A message you are not a party to is
  indistinguishable from one that does not exist — never leak other agents'
  traffic through error messages.
- **Schema changes are migrations**, append-only once released. Never let an
  old binary write a newer schema (`SCHEMA_TOO_NEW`).
- **Windows first, no native modules, no runtime dependencies**: schemas are
  `src/core/z`, the MCP protocol is `src/mcp/protocol`. **Never bump `vite` or
  work around Smart App Control** without reading
  [Dependencies](docs/development.md#dependencies) first.
- **Small modules.** 300 lines per file, 500 per test file, no whitelist
  (guard: `size-budget.test.ts`). Over budget → split, one operation per file.

## Conventions

- Names: camelCase functions/variables and tool/CLI *argument* fields;
  snake_case DB columns and MCP tool names; PascalCase types and schemas
  (schema and its type share a name: `export const X = …; export type X = z.output<typeof X>`).
- Errors: throw `HubError(code, message, details)`; the message must stand on
  its own and say how to fix the problem.
- Tests: table-driven for pure logic; call operations with `Input.parse(...)`.
