# OpenCode probe

Asks the **installed** OpenCode the questions the hub's OpenCode adapter depends on.
Run it when OpenCode has a new version, before raising the version the adapter trusts:

```
node scripts/probe-opencode/index.ts                  # under a minute
node scripts/probe-opencode/index.ts --only wake      # one question
node scripts/probe-opencode/index.ts --slow           # also the questions that wait a minute
node scripts/probe-opencode/index.ts --windows <dir>  # also two real windows
```

Each line is one fact, named by its row in the
[plan's evidence table](../../docs/plans/202701/plan-20270101-opencode-adapter.md#evidence)
(`F0.1` to `F0.3`: the questions of its task F0), with what was seen. `NOT` marks one that
no longer holds, and the run then exits with 1.

`--windows` needs a terminal library, which this repo doesn't have: `<dir>` is a folder of
`node-pty`, as VS Code and its relatives ship it. Without it the run says that it skipped them.

Every question runs in its own temp folder: its own OpenCode config, data, state and cache
folders, hub database path, two git repos and a fake model on localhost. No account, no
quota, and never the user's OpenCode or hub. It stops the servers and windows it started,
and only those, and removes the folder, also after a failure.

| Question | File |
| --- | --- |
| `hooks`, `wake` (in every state a session can be in), `compaction` | `turns.ts` |
| `folders`, `reload`, `child` (the hub's own server, built from `src/`; timed alone, last) | `places.ts` |
| `edits`, `patches` | `edits.ts` |
| `subagents` (and forks), `sideThreads`, `machines`, `move` | `sessions.ts` |
| `rpc`, `tools` | `rpc.ts` |
| `hub`: the hub's own plugin, built from `src/`, at work in OpenCode | `hub.ts` |
| `unload`, `longCalls` (only with `--slow` or `--only`) | `slow.ts` |
| `windows` | `windows.ts` |

`plugin/` is the plugin OpenCode gets: it logs what it sees and does what its `config.json`
says (the options are listed in `plugin/server.js`). To ask something about another plugin,
open a rig with `plugin: null` and call `rig.install(name, folder, config)`; `rig.ts` has the
rest: sessions, prompts, events, model requests, RPC calls, a server restart.
