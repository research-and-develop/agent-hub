# Adapters

One directory per agent harness (`claude/`, `codex/`, `opencode/`, `gemini/`,
`hermes/`). An adapter is the ONLY agent-specific code in the hub. It:

1. **Declares capabilities per verified version.** For each agent version it
   was tested against, it states the highest `DeliveryLevel` it supports
   (`pull` < `in-turn` < `turn-end` < `idle-wake`). An unrecognised version
   falls back to `pull`, never to a guess.
2. **Translates hook payloads.** It parses the harness's hook JSON (stdin) with
   a zod schema, calls core, and prints exactly the JSON that harness expects
   on stdout. Recorded real payloads live in `fixtures/<agent>/<version>/` and
   are replayed by tests, so a harness changing its format fails a test
   instead of silently degrading delivery.
3. **Never touches the DB directly.** It goes through `src/core`, like the MCP
   server and the CLI.

None exist yet: the Claude Code adapter comes first (phase 2 in
`docs/design.md`), after the idle-wake test proves its `idle-wake` level.
