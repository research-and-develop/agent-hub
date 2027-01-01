# Adapters

One directory per agent harness (`claude/`, `codex/`, `opencode/`, `gemini/`,
`hermes/`). An adapter is the ONLY agent-specific code in the hub. It:

1. **Declares capabilities per verified version.** For each agent version it
   was tested against, it states the highest `DeliveryLevel` it supports
   (`pull` < `in-turn` < `turn-end` < `idle-wake`). An unrecognised version
   falls back to `pull`, never to a guess.
2. **Translates hook payloads.** It parses the harness's hook JSON (stdin) with
   a schema, calls core, and prints exactly the JSON that harness expects
   on stdout. Recorded real payloads live in `<agent>/fixtures/<version>/` and
   are replayed by tests, so a harness changing its format fails a test
   instead of silently degrading delivery.
3. **Never touches the DB directly.** It goes through `src/core`, like the MCP
   server and the CLI.
4. **Works in any project, or none.** The hub is machine-wide, so an adapter's
   hooks also run for sessions outside a repo (`ctx.project()` is null there).
   Only the edit gate needs a repo.

`shared/` holds what every harness's hooks need and imports core only, never a
harness's directory: framing of untrusted text (`framing.ts`), the digest, hold
and edit-gate decisions with their wording (`digest.ts`, `hold.ts`, `gate.ts`),
the orientation text (`orient.ts`), the hook's hub context (`hookContext.ts`),
versions and levels (`version.ts`) and finding a CLI (`findOnPath.ts`). For harnesses
whose hooks run in the session's own server: what every hook call records
(`hookRun.ts`), waiting for a wake (`waiting.ts`), its words (`wakeText.ts`), and the
files a patch names (`patchPaths.ts`). Each takes a context and ids, never a payload.

`claude/` is the first adapter; how it works is in
[`docs/claude-code-adapter.md`](../../docs/claude-code-adapter.md). Its files:
its pid rule (`harnessPid.ts`), capability table (`capabilities.ts`), payload
schemas (`payloads.ts`), output builders (`output.ts`), the session's name
(`title.ts`), the settings
and allow-rule edits `hub install` makes (`install.ts`, `permissions.ts`), and the
dispatch `dist/hook.js` calls (`dispatch.ts`); event handlers go in `events/`
(H1 session start, H2 in-turn digest, H3 turn-end hold, H5 edit gate, and
the doorbell: async Stop and SessionStart hooks whose exit 2 wakes an idle session).

`codex/` is the second; how it works is in
[`docs/codex-adapter.md`](../../docs/codex-adapter.md). Codex's hooks are MCP tool calls, so they run in the session's own server process:
`src/mcp/codexHook.ts` receives them and `dispatch.ts` handles them, never
`dist/hook.js`. Its files: whose call it is (`caller.ts`), versions and levels
(`capabilities.ts`), `payloads.ts`, `output.ts`, handlers in `events/`,
waking an idle session (`waker.ts`), finding
and running the `codex` CLI (`codexCli.ts`), and what `hub install codex` writes:
the hooks (`install.ts`) and the MCP entry (`mcpEntry.ts`). **The hooks are frozen**
(`hooks.frozen.json`): Codex asks every user to approve a changed or moved hook
again, so behaviour changes go into the server. Beside each recorded call,
`<name>.expected.json` holds two answers: with messages waiting, and with none.

`opencode/` is being built ([plan](../../docs/plans/202701/plan-20270101-opencode-adapter.md)).
A plugin inside OpenCode calls the hidden tool `opencode_hook` of a server process it
starts per session: `wire.ts` (the events and answers, which the plugin is built from
too), `sessionId.ts`, `dispatch.ts`, `events/`, `capabilities.ts`. The plugin itself is `src/plugin/`.

`harness.ts` maps an MCP client to its harness and process. An adapter imports
core only; `mcp` and `cli` import adapters.
