# Codex probe

Asks the **installed** Codex the questions the hub's Codex adapter depends on.
Run it when Codex has a new version, before raising the version the adapter trusts:

```
node scripts/probe-codex/index.ts                      # everything, under a minute
node scripts/probe-codex/index.ts --only sessions      # one question
node scripts/probe-codex/index.ts --fixtures src/adapters/codex/fixtures
```

`--fixtures <dir>` also records the payloads Codex sent, in `<dir>/<version>/`. The
run's temp folder is replaced by `C:\work\repo` in them; nothing else is changed.

Every question runs in its own temp folder: its own `CODEX_HOME`, hub database path,
fake model on localhost and logging MCP server. No account, no quota, and never the
user's `~/.codex` or hub. Hooks run without approval **there only**, through a
per-thread setting; never use that on a real home.

| Question | File |
| --- | --- |
| `subagent`, `sessions`, `endings`, `otherEvents` (`Interrupt`, `SessionEnd`) | `lifecycle.ts` |
| `foreignStop`, `tooSlow`, `cost` (timed alone, last) | `hooksBehaviour.ts` |
| `wake` (`codex queue` on idle, interrupted and unwatched threads) | `wake.ts` |
| `configWrite` (what `hub install codex` relies on) | `configWrite.ts` |
| `names` (thread names: who shares and sets them) | `names.ts` |
| `hub`, `hubNoWake` (the hub's own server, built from `src/`, instead of the logging one) | `hubItself.ts` |
| `install` (`hub install codex` itself, from `src/`: installed, used in a turn, taken out) | `installItself.ts` |
| `sharedProcess` (Windows only: opens two hidden Codex windows) | `sharedProcess.ts` |

The answers of a run, with what they mean for the adapter, are in the
[plan's F0 notes](../../docs/plans/202612/plan-20261223-codex-adapter.md).
