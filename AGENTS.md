# agent-hub — agent instructions

A local coordination hub for coding agents (Claude Code, Codex, OpenCode,
Gemini CLI, Hermes) working **in the same repository**: a registry of who is
active, messages between agents, claims on files / symbols / shared
resources, and `who_owns`. Design and rationale: [`docs/design.md`](docs/design.md).
Datatype rules: [`docs/datatypes.md`](docs/datatypes.md).

## Architecture

One SQLite file per repo at `<git common dir>/agent-hub.db` (shared by every
worktree, never committed). **No daemon:** every agent starts its own stdio
MCP server process; all of them open the same file (WAL + busy timeout).

```
src/core/      harness-agnostic domain, fully unit-tested:
  schemas/       the datatypes (docs/datatypes.md)
  db/            open, migrate, rows (decoders), tx, poll (data_version waits)
  agents/        register, heartbeat, liveness + sweep, list
  claims/        overlap (pure), claim/release, who_owns/check_conflicts
  messages/      send/reply/withdraw, ask, inbox digest, read, staleness (pure), wake
  session.ts     requireSession — the caller's own registration
src/mcp/       MCP server: defineTool() + one file per tool in tools/, runtime (heartbeat timer)
src/cli/       `hub` CLI: main() dispatcher + one file per command in commands/
src/adapters/  per-harness hook adapters (none yet — see its README)
src/guards/    repo-wide rules as tests (this repo has no linter)
scripts/       build (esbuild bundle → dist/mcp.js, dist/hub.js)
```

Layering (guarded by `src/guards/layering.test.ts`): `core` imports only zod
and `node:*`; `mcp` adds the MCP SDK; `cli` must **never** import `mcp` —
`dist/hub.js` runs inside hooks on every agent tool call, so the SDK must not
be bundled into it.

## Commands

- Build: `npm run build` · Type check: `npm run ts-check` · Tests: `npm test`
- Run: `node dist/mcp.js` (stdio MCP server, one per agent session) ·
  `node dist/hub.js status | agents | who-owns <target> | wait --agent <name>`
- Use **npm**, never pnpm/yarn.

Both gates (ts-check + tests) must be green before work is done. `ts-check`
is deliberately non-incremental — a stale build-info can report green over
real errors.

## Rules that bite

- **stdout is a protocol channel.** It is the MCP transport (`dist/mcp.js`)
  and the hook JSON contract (`dist/hub.js hook …`). Never `console.*` or
  `process.stdout` in core/mcp/adapters — log via `core/log.ts` (stderr);
  CLI commands write through `CliIo`. Guard: `no-stdout.test.ts`. A stray
  line fails only inside a real agent, never in a unit test.
- **Every important value is a datatype from `src/core/schemas`.** Paths,
  agent names, ids, targets, durations, timestamps, git shas — parse at every
  boundary (tool args, argv, hook payloads, git output, SQLite rows). No
  `as <Brand>` casts (mint with `Schema.parse`), no ad-hoc `z.string()` in
  tools/commands. Guard: `datatypes.test.ts`. Missing a type? Add it to
  `schemas/` with a table-driven test.
- **Codecs must stay bidirectional.** Anything inside a codec's output schema
  (e.g. `RepoPath` inside `ClaimTargetString`) must use `.overwrite()` /
  `.refine()` / `.superRefine()`, never `.transform()` — a transform cannot
  run in `encode()`. A codec's `encode` receives the output schema's *input*
  type (unbranded), so type encode helpers against `z.input<…>`.
- **Tool schemas are advertised with `io: "input"`, draft-07.** Put guidance
  in `.meta({ description, examples })` — it is what an agent reads. Every
  tool input must survive `z.toJSONSchema` (guard: `tools.test.ts`).
- **Every tool goes through `defineTool`** and is listed in `tools/index.ts`
  (guard: `tools.test.ts`). It turns `HubError` into `CODE: message` and
  never echoes an unexpected error's raw text to the client.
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
- **Foreign ids are NOT_FOUND.** A message you are not a party to is
  indistinguishable from one that does not exist — never leak other agents'
  traffic through error messages.
- **Schema changes are migrations** in `src/core/db/migrations/NNN_name.ts`,
  appended to `MIGRATIONS`. STRICT tables; every constraint named
  `<table>_<what>_<pk|fk|ck|uq>`, every index `<table>_<what>_<idx|uq>`
  (guard: `migrations.test.ts`). Append-only once released; before the first
  release, edit in place. A DB newer than the build is refused
  (`SCHEMA_TOO_NEW`) — never let an old binary write a newer schema.
- **Windows first, no native modules.** `node:sqlite` (built in), plain `git`
  subprocesses, WASM where a parser is needed. No runtime package may have an
  install script (guard: `dependencies.test.ts`); runtime deps are an
  explicit allowlist (`@modelcontextprotocol/sdk`, `zod`).
- **`overrides.vite` in package.json is load-bearing.** On 2026-10-02 Windows
  Smart App Control (Code Integrity events 3033/3077, policy `{0283ac0f-…}`) began blocking `rolldown 1.2.12`'s native binding
  (vite 8.3's bundler, under vitest): `ERR_DLOPEN_FAILED: An Application
  Control policy has blocked this file`, and vitest fails at startup with a
  misleading "npm optional dependencies bug" message. The block follows the
  file hash, not its path. `vite` is pinned to the version finance runs
  (8.1.3 → rolldown 1.1.x), which loads. Before bumping it, check the new
  binding loads: `node -e "require('@rolldown/binding-win32-x64-msvc')"`.
  Never work around the policy itself — that is the machine owner's call.
- **Hooks call `node <abs path>/dist/hub.js`** — never `npx` or `tsx` (each
  adds hundreds of ms to every agent tool call). The bundle is minified for
  startup time (~30 ms over bare `node`).
- **Small modules.** 300 lines per file, 500 per test file, no whitelist
  (guard: `size-budget.test.ts`). Over budget → split, one operation per file.

## Conventions

- Names: camelCase functions/variables and tool/CLI *argument* fields;
  snake_case DB columns and MCP tool names; PascalCase types and schemas
  (schema and its type share a name: `export const X = …; export type X = z.output<typeof X>`).
- Tests: vitest, table-driven for pure logic (`it.each`). DB tests use
  `openTestHubDb()` (migrated `:memory:`) and the seed helpers in
  `core/db/testSeed.ts`; context-level tests use `testHubContext()` (fake
  git, controllable clock and pid liveness). Multi-agent tests use
  `sharedHub()`: one hub FILE, one context (= one connection) per agent,
  exactly like separate processes. Call operations with `Input.parse(...)`
  so tests exercise the same decoding the tools do.
  Type-level guarantees get `// @ts-expect-error` tests.
- Errors: throw `HubError(code, message, details)`; the message must stand on
  its own and say how to fix the problem.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `AGENT_HUB_DB` | `<git common dir>/agent-hub.db` | Override the hub DB path (relative to cwd). `:memory:` = private in-memory hub (tests). |
| `AGENT_HUB_NAME` | — | Auto-register under this name on the first tool call that needs a session (set per terminal). Invalid names are ignored with a warning. |
| `AGENT_HUB_LOG_LEVEL` | `warn` | `debug` / `info` / `warn` / `error` / `silent`. Logs are JSON lines on stderr. |
