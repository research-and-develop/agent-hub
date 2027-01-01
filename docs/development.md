# Development

Working detail moved out of `AGENTS.md`, which keeps only the rules every
task needs. Datatype and codec rules are in [`datatypes.md`](datatypes.md).

## Testing

- vitest; table-driven tests (`it.each`) for pure logic. Type-level
  guarantees get `// @ts-expect-error` tests.
- **DB tests:** `openTestHubDb()` (`core/db/open.ts`) gives a migrated
  `:memory:` database; seed rows with `seedAgent` / `seedClaim` from
  `core/db/testSeed.ts`.
- **Context-level tests:** `testHubContext()` (`core/testContext.ts`) gives a
  fake git, a controllable clock and controllable pid liveness.
- **Multi-agent tests:** `sharedHub()` uses one hub FILE and one context
  (= one connection) per agent, exactly like separate processes.
- Call operations with `Input.parse(...)`, so tests exercise the same
  decoding the tools do.
- **Never the real hub:** `vitest.setup.ts` points `HOME`, `USERPROFILE`,
  `LOCALAPPDATA` and `os.homedir()` at a temp folder for every test file and
  drops `AGENT_HUB_DB` (guard: `no-real-hub.test.ts`). Call `os.homedir()` on
  the `node:os` default export, never as a named import, or the setup can't
  redirect it. `testHubContext({ project })` puts an agent in a given repo
  (`null` = outside any repo); `ctx.calls` counts git and git-dir lookups.

## Schema migrations

- One file per migration in `src/core/db/migrations/NNN_name.ts`, appended
  to `MIGRATIONS` in `migrations/index.ts`; versions are contiguous from 1.
- Tables are STRICT. Every constraint is named `<table>_<what>_<pk|fk|ck|uq>`,
  every index `<table>_<what>_<idx|uq>`. Guard: `migrations.test.ts`.
- Append-only once released; before the first release, edit in place.
- A DB newer than the build is refused with `SCHEMA_TOO_NEW`, without being
  touched. Never let an old binary write a newer schema.
- `openHubDb` (MCP server, CLI) migrates; on a current DB that is one read and
  no transaction, so opening never waits for another agent's write lock.
  Hooks open with `openForHook`: no create, no migrate, and `null` (fail open)
  for a missing file or any other schema version.
- `messages.rowid` values are delivery cursors (`agents.nudged_upto`,
  `stop_held_upto`; `src/core/messages/cursors.ts`). Never `VACUUM`, and never
  rebuild `messages` (create a copy, drop, rename) in a migration unless it
  maps the cursors in the same transaction. Guard: `no-vacuum.test.ts`.
- A migration must leave a still-running older MCP server working: new
  columns are nullable with no default (see `migration002.test.ts`,
  `migration003.test.ts` to `migration006.test.ts`, which replay frozen statements of the previous
  version on the new one).
- The file serves every project on the machine, so one migration reaches all of
  them. Delete old rows only through `pruneOld`, and call that only from the
  MCP server's heartbeat timer. Guard: `no-prune-outside-runtime.test.ts`.
- After a schema change, hooks do nothing until the DB is migrated:
  `npm run update:live` does it (see [Updating the live hub](#updating-the-live-hub)).

## Updating the live hub

`dist/` is live: the installed hooks and MCP server run from it, so a build
reaches every open agent session on the machine. No uninstall is needed.

- **`npm run update:live`** does all of it and stops at the first failure: type
  check, build, `hub status` (migrates the DB and names the sessions to
  restart), `hub install codex --update` (refreshes Codex where the hub is
  installed for it, with the choices made then; does nothing elsewhere),
  `hub install claude` (adds hooks a new version brings). That last one installs
  with the defaults; pass opt-outs or a scope along, since they aren't
  remembered: `npm run update:live -- --no-doorbell`. Only the recorded Node is
  kept ([which Node](claude-code-adapter.md#which-node)). It doesn't run the tests.
- **`npm run build` alone** is enough when only hook or CLI code changed. It
  compiles in memory and then renames the new files over the old ones
  (`scripts/replaceFiles.ts`), so a failed build leaves the working files live
  and a hook never finds one missing.
- **Which sessions to restart:** an MCP server keeps the code it started with.
  Each records a hash of its `dist/mcp.js` (`agents.server_build`,
  `src/core/build.ts`), and `hub status` lists the live sessions whose hash
  isn't that of the `mcp.js` beside it. A change to hooks or the CLI only
  leaves that hash alone. A doorbell already waiting keeps its old code until
  the session's next turn. **Codex's hooks run in that server**, so a Codex
  session needs the restart for a change to its hooks too.

## MCP tools

- One file per tool in `src/mcp/tools/`, built with `defineTool`, listed in
  `tools/index.ts` (guard: `tools.test.ts`). The input schema is one of the
  operation inputs in `core/schemas/inputs.ts`.
- Schemas are advertised in their wire form as draft-07 JSON Schema
  (`z.toJsonSchema`). Guidance goes in `.meta({ description })`: it is what an
  agent reads.
- `src/mcp/protocol/` is the server itself: JSON-RPC 2.0 over stdio, tools
  only, protocol revisions up to 2025-11-25 (`messages.ts`). Revision
  2026-07-28 dropped the `initialize` handshake; its clients probe with
  `server/discover` and fall back when that is refused, so the hub refuses it.
  Serving it natively means `server/discover`, and registering a session
  without a handshake. For Codex it must stay refused: Codex would then run several
  threads through one process, and the hub takes one process for one session. After changing the protocol, test it with a client that
  is not ours too: `claude mcp get agent-hub`, or the official SDK's client in
  a scratch folder (never a dependency here).
- Tool names are `hub_<name>`, defined once in `TOOL` (`src/core/toolNames.ts`).
  Any text an agent reads (results, errors, instructions, hook output) names a
  tool as `${TOOL.x}`, never bare. Guard: `tool-names.test.ts`.
- Two tools are outside `defineTool` and `tools/index.ts`, because hooks call them and
  no agent (`src/mcp/hookTool.ts`): `codex_hook`, listed only to a Codex that can use it
  and hidden from the model ([codex-adapter.md](codex-adapter.md#key-contracts--invariants)),
  and `opencode_hook`, listed only to the hub's own plugin in OpenCode, which is being built
  ([plan](plans/202701/plan-20270101-opencode-adapter.md)).
- Every connected agent pays for the tool list and the server
  `instructions` (`serverInstructions()` in `src/mcp/server.ts`, at most 1200
  characters) in its
  context. Keep both short; harnesses that load full schemas up front pay
  for every description on every session.

## Hooks and CLI commands

- One file per command in `src/cli/commands/`, dispatched by `main()`;
  output goes through `CliIo`, never `console.*`.
- Hooks run `dist/hook.js` (`src/hook/`), its own entry, on every agent tool
  call: `node <abs path>/dist/hook.js claude <event>`, never `npx` or `tsx`
  (each adds hundreds of ms). It exits 0 and writes one JSON object or
  nothing; every failure fails open. One exception: an adapter's async hook
  (Claude Code's doorbell, installed only as async hooks) exits 2 when
  it claims a wake, with exactly the wake text on stderr; log lines are held
  until the end and dropped then (`src/hook/index.ts`). It opens the hub with
  `openForHook`, never spawns git (walk-only git dirs, no git port) and never
  sweeps; the doorbell writes only its waiter slot and its claim, and the one
  that starts with a session also that session's name.
  Measure with `npm run build && npm run bench:hook` (2026-12-21, i7-12800H:
  bare node 33 ms, hook with a hub DB 67 ms median). `-- --servers 20` adds 20
  real MCP servers on the bench DB and times `hub_list_agents` with 30 live
  agents. Compare builds in alternating runs: the same hook has measured 67 to
  173 ms median on this machine, moving with bare node.
- **`src/plugin/` runs inside the OpenCode server,** on Bun, for every window of the user. It never
  opens the hub's file, writes nothing to stdout or stderr unless `AGENT_HUB_LOG_LEVEL` is set,
  and no error may leave a hook, or it ends the user's turn. What it shares between folders and
  reloads lives on `globalThis`: after a change to the shape of `Shared` or of anything in it, raise the
  number in `KEY` (`registry.ts`). `npx vitest run src/plugin` runs it with the real `mcp.js` in a
  fake OpenCode; `node scripts/probe-opencode/index.ts --only hub` in the real one.
- **All three Node entries must still start on a Node that is too old,** to say so in
  one line (`core/nodeVersion.ts`). Each imports its `requireNode` before anything
  else, `scripts/bundle.ts` lowers the syntax to Node 18, and `node:sqlite` is
  loaded on use in `core/db/open.ts`: import only its types. Guard:
  `scripts/bundle.test.ts`, which runs the real bundles.
- Each event's recorded payload has its expected output beside it
  (`fixtures/<version>/<name>.expected.json`, `null` = no output), replayed by
  `src/hook/run.test.ts`.
- Adapter contract (capabilities per verified version, recorded payload
  fixtures): [`src/adapters/README.md`](../src/adapters/README.md). How the
  Claude Code adapter's hooks, install and doorbell work:
  [`claude-code-adapter.md`](claude-code-adapter.md). Codex's hooks don't run
  `dist/hook.js`: [`codex-adapter.md`](codex-adapter.md).

## Dependencies

- **No runtime dependencies.** zod and the MCP SDK were replaced on
  2026-12-23 by `src/core/z` and `src/mcp/protocol`: the hub used a small part
  of each, and the SDK alone brought in 90 packages, an HTTP stack among them.
  Adding one is a design decision: it goes in the allowlist in
  `dependencies.test.ts`, without an install script. No native modules:
  `node:sqlite`, plain `git` subprocesses, WASM where a parser is needed.
- npm only, never pnpm or yarn. `npm audit` should report nothing.

### `overrides.vite` and Smart App Control

`overrides.vite` in `package.json` is load-bearing. On 2026-10-02 Windows
Smart App Control (Code Integrity events 3033/3077, policy `{0283ac0f-…}`)
began blocking the native binding of `rolldown 1.2.12` (vite 8.3's bundler,
under vitest): `ERR_DLOPEN_FAILED: An Application Control policy has blocked
this file`, and vitest fails at startup with a misleading "npm optional
dependencies bug" message. The block follows the file hash, not its path.

`vite` is pinned to 8.1.7 (rolldown 1.1.8), which loads and has the fix for
vite's remote code execution advisory (GHSA-p4f5-76q4-ffq7, below 8.1.7). To
bump it, install the new `@rolldown/binding-win32-x64-msvc` in a scratch folder
first and check there that it loads:

```sh
node -e "require('@rolldown/binding-win32-x64-msvc')"
```

Never work around the policy itself: that is the machine owner's call.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `AGENT_HUB_DB` | Windows `%LOCALAPPDATA%\agent-hub\hub.db`, elsewhere `~/.agent-hub/hub.db` | Override the machine-wide hub DB path (relative to cwd). `:memory:` = private in-memory hub (tests). A network share or OneDrive path logs a warning. |
| `AGENT_HUB_NAME` | none | Auto-register under this name as soon as the MCP client connects (set per terminal); if that fails, on the first tool call that needs a session. The name stays: neither `hub_register` nor the session's name in the CLI changes it. Invalid names are ignored with a warning. |
| `AGENT_HUB_AUTO_REGISTER` | `1` | `0` (also `false` / `no` / `off`) stops the MCP server joining under a default name (`<repo-folder>-<n>`, outside a repo `<folder>-<n>`); the session then waits for `hub_register`. `AGENT_HUB_NAME` still registers. Unknown values warn and keep it on. The CLI and hooks never register. |
| `CLAUDE_PID` | set by Claude Code | Read, never set: the Claude Code process a hook or Bash command belongs to (`src/adapters/claude/harnessPid.ts`). The MCP server doesn't get it and uses its parent pid. |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | Read, never set: Claude Code's config dir; `hub install claude --scope user` writes hooks to `settings.json` there. |
| `AGENT_HUB_RETENTION_DAYS` | `30` | Days the hub keeps ended sessions, released claims and quiet threads (a positive integer; anything else warns and uses 30). Sessions that never sent, received or claimed anything go after 1 day. |
| `AGENT_HUB_LOG_LEVEL` | `warn` | `debug` / `info` / `warn` / `error` / `silent`. Logs are JSON lines on stderr. |
