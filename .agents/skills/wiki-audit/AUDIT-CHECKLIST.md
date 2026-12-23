# Master audit checklist — agent-hub

The category catalog the `wiki-audit` skill draws from. Pull the categories the
audit's scope maps to (the table in `SKILL.md`); a `full` audit covers all 12.
For each category, report a finding or an explicit "checked, nothing notable".

## Reporting shape (per finding)

1. **Title**: one line.
2. **Severity**: Critical / High / Medium / Low / Info, with one sentence on impact and likelihood.
3. **Location**: file path(s), function or line, or SQL statement.
4. **What's wrong**: the concrete defect, not a category.
5. **Why it matters**: a realistic failure scenario, ideally as an interleaving of two agents.
6. **Fix**: specific remediation, with a snippet where possible.
7. **Confidence**: High / Medium / Low, and what would raise it.

End with a prioritised summary, the top items to fix first, any **systemic
patterns**, and anything you could not inspect.

## This repo's context (baseline — verify, don't assume)

- **Shape:** no daemon. Every agent session runs its own `dist/mcp.js` (stdio
  MCP server); hooks run `dist/hook.js`. All of them open one machine-wide
  SQLite file (`src/core/location.ts`). A session's project is its repo's git
  common dir, null outside a repo (`src/core/project.ts`); path claims never
  cross projects, messages and resource claims do.
- **DB:** `node:sqlite`, WAL, `synchronous = NORMAL`, `foreign_keys = ON`,
  `busy_timeout` 5 s (`src/core/db/open.ts`). Every write goes through
  `withImmediateTx` (`BEGIN IMMEDIATE`; return commits, throw rolls back).
  Waits poll `PRAGMA data_version`.
- **Liveness:** heartbeat every 20 s; dead after 90 s **or** when the pid is
  gone (`src/core/agents/liveness.ts`). Every reader sweeps first; no janitor.
- **Threat model:** every process runs as the same local user, so a
  malicious local process is out of scope. What *is* in scope: buggy or
  confused agents, races between agents, and **message text from one agent
  steering another** (permissions don't transfer).
- **Platform:** Windows first; no native modules; Smart App Control blocks
  unsigned native binaries on this machine.
- The rules in `AGENTS.md` "Rules that always apply" are the house patterns:
  check each one still holds on the audited surface.

---

## 1. SQLite schema & queries

- STRICT tables; named constraints and indexes (`migrations.test.ts`);
  missing `NOT NULL` / `CHECK` / FK / `UNIQUE` that only app code enforces.
- Migrations: append-only once released; an old binary meeting a newer schema
  is refused, never written to; two processes migrating the same new file.
- `NULL` semantics in predicates; `NOT IN` with NULLs.
- Hot queries (inbox, sweep, claim overlap, wake) use an index; result sizes
  are bounded.
- Every row is decoded through its schema (`decodeRow`); no raw column
  values leak past `db/`.

## 2. Transactions & concurrency between agents

- Check-then-write (claim overlap, name takeover, question hand-off) inside
  one `withImmediateTx`, not a read outside and a write inside.
- A refusal after a write **throws**; a returned refusal commits the write.
- Nothing slow inside a transaction: git, filesystem walks, sleeps, network.
- No nested transactions (`requireSession` and `sweepDeadSessions` write).
- Busy timeout exceeded: is `SQLITE_BUSY` handled, and is the error an agent
  sees actionable?
- Multi-statement reads that need one consistent snapshot.
- Interleave two agents step by step on every write path you audit.

## 3. Sessions, liveness & identity

- Sweep before every read of live agents or claims.
- Windows pid reuse; heartbeat timer drift; a suspended (sleeping) process
  coming back after being swept: its claims must stay released.
- Name takeover: only from an ended session; open questions move, notices don't.
- `AGENT_HUB_NAME` auto-registration; invalid names ignored, not crashing.
- Session end on process exit, including Windows console close and a killed
  parent shim.

## 4. Messages & delivery

- Foreign ids are `NOT_FOUND`: no error, count or digest reveals traffic the
  caller is not a party to.
- Staleness labels (`live`, `changed-since`, `obsolete`, `expired`,
  `resolved`, `sender-gone`) computed correctly at delivery time.
- Newer-replaces-older only for the same sender and target.
- `ask` blocks within bounds; a late answer still reaches the inbox.
- Waking: questions only, live senders only, once per message
  (`notified_at`), at most 6 per sender per hour; `hub wait` exit codes.
- The unread nudge appears on every tool result while something is unread.

## 5. Claims & targets

- Overlap rules across file / dir / symbol / resource; sibling symbols never
  overlap; `allowOverlap` is explicit.
- Path normalisation: separators, `./`, trailing slash, **case** (Windows file
  systems are case-insensitive: `src/A.ts` vs `src/a.ts`).
- TTL expiry and renewal; release on session end; refusal names the holder,
  its claim and its reason.

## 6. Protocol channels & boundaries

- stdout carries only protocol: MCP frames from `dist/mcp.js`, hook JSON from
  `dist/hub.js hook …`. Any stray write (a dependency's `console.log`, a
  warning) breaks a live agent.
- Every boundary parses with a schema: tool args, argv, hook payloads, git
  output, SQLite rows, env vars. No `as <Brand>` casts.
- Advertised JSON Schema (`io: "input"`) matches what `parse` accepts.
- `defineTool`: `HubError` → `CODE: message`; unexpected errors never echo
  raw text, paths or SQL to the client.

## 7. Untrusted agent input

- Message bodies, task summaries and claim reasons are another agent's words.
  Where they are shown to an agent (tool results, digests, hook output,
  `hub wait` output), are they marked as coming from another agent, with no
  way to pass as hub or user instructions?
- Length and character limits (control characters, ANSI escapes, very long
  lines) on everything echoed back.
- A woken agent acts for its peer: nothing lets one agent borrow another's
  permissions.

## 8. Processes, git & Windows

- git subprocesses: argument arrays (no shell), timeouts, cwd, behaviour
  outside a work tree, worktrees sharing one common dir.
- Starting or stopping harness processes tracks the real child pid, not an
  npm `.cmd` shim.
- Encodings: UTF-16LE with BOM from PowerShell `Out-File`; CRLF.
- `AGENT_HUB_DB` relative paths; the DB on a network or synced drive (WAL
  needs shared memory).

## 9. Cost per call & context

- `dist/hub.js` startup (≈30 ms over bare `node`); `src/mcp` not bundled
  into it; no `npx` / `tsx` in hook commands.
- Queries per tool call and per hook call; `hub wait` polling cost.
- Tool descriptions and server `instructions`: every connected agent pays for
  them in context, on every session.

## 10. Error handling & resilience

- Corrupt or locked DB, schema too new, disk full: clear refusal, no partial writes.
- Timers and handles cleaned up on exit; unhandled rejections; a crash
  mid-transaction.
- Error messages stand on their own and say how to fix the problem.

## 11. Tests & guards

- Risky areas above are covered, including multi-agent tests through
  `sharedHub()` (one file, one connection per agent), not just one connection.
- Pure logic is table-driven; type guarantees have `@ts-expect-error` tests.
- Guards still catch what they claim (try to defeat each one mentally): no-stdout,
  datatypes, layering, size budget, dependencies, skills.

## 12. Dependencies & build

- No runtime dependencies (allowlist in `dependencies.test.ts`); no install
  scripts; lockfile committed; `npm audit` clean.
- `overrides.vite` still loads under Smart App Control.
- Bundles are reproducible from `npm run build`; source maps don't ship
  anything sensitive.
