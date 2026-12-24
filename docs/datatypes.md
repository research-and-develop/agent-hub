# Datatypes

Every important value in the hub is a schema in `src/core/schemas/`, built with
the hub's own small library, `src/core/z` (`z.string()`, `z.object()`…). The
schema is the single source of truth for that value's **shape**, its
**canonical form**, its **rules** and the **error text** an agent sees when
it gets one wrong.

## Principles

1. **Branded.** `RepoPath`, `AgentName`, `MessageId`… are distinct types at
   compile time even though they're all strings at runtime. A brand means
   the value went through its schema. Forging one with `as` is banned
   (guard: `datatypes.test.ts`), and `@ts-expect-error` tests prove the
   brands don't mix.
2. **Normalising.** Input is accepted in every reasonable shape and stored in
   exactly one. For example, `.\src\a.ts`, `./src/a.ts` and `src//a.ts/` are
   all `src/a.ts`. Normalisation is never lossy guessing: a name is
   lowercased but never rewritten.
3. **Bidirectional codecs.** A value with a wire form different from its
   domain form is a `z.codec`. `parse` (decode) runs at the edge, and
   `encode` produces the canonical wire/storage form. For a target,
   `encode(decode(s))` **is** the DB key.
4. **Self-explaining.** Each rule's error message says what's expected,
   usually with an example, and `.meta({ description })` puts the same
   guidance into the JSON Schema an MCP client sees.
5. **Parsed at every boundary:** tool args, argv, hook payloads, git output,
   SQLite rows (`decodeRow`). Nothing is cast.

## Catalogue

| Type | Wire form | Canonical / domain form | Key rules |
| --- | --- | --- | --- |
| `AgentName` | `"Public-API"` | `public-api` | `[a-z0-9_-]`, starts and ends alphanumeric, ≤ 48 chars; trimmed and lowercased only |
| `SessionTitle` | `" Fix the\tlogin bug! "` | `Fix the login bug!` | a session's name in its harness, any script: one line, single spaces, cut at 200 characters (Claude Code's own limit); `agents.title`, `title_set`. The hub name made from it: `nameFromTitle` (`core/agents/names.ts`) |
| `NameSource` | enum | | who chose a hub name: `agent` · `env` (AGENT_HUB_NAME) · `harness` (it follows the title); NULL = the hub; `agents.name_from` |
| `AgentKind` | enum | | `claude-code` `codex` `opencode` `gemini` `hermes` `other` |
| `DeliveryLevel` | enum (ordered) | | `pull` < `in-turn` < `turn-end` < `idle-wake`; `supportsDelivery(declared, wanted)`, `minDelivery(a, b)` |
| `HarnessKind` | enum | | every `AgentKind` but `other`: a harness a session can be linked to (`agents.harness`) |
| `InstallScope` | enum | | `user` (default; all projects) · `local` (this checkout, not committed) · `project` (committed); `hub install <agent> --scope` |
| `ListScope` | enum | | `all` (default; this project's agents in full, every other project's one line each) · `project` (this project only) |
| `HarnessVersion` | string | trimmed | the MCP client's `clientInfo.version`, one line, ≤ 64 chars; adapters compare it, unreadable = unverified |
| `ServerBuild` | string | | a build of the MCP server: the first 12 hex digits of its file's SHA-256 (`core/build.ts`); compared for equality only; `agents.server_build` |
| `PromptId` | string | trimmed | the harness's id for one turn (Claude Code's `prompt_id`), one line, ≤ 128 chars; opaque; `agents.turn_id`, `stop_held_turn` |
| `Pid` | integer | | positive; liveness also needs a heartbeat (Windows reuses pids) |
| `SessionId` `MessageId` `ThreadId` `ClaimId` | UUID, any case | lowercase UUID | mutually incompatible brands; minted by `newXxxId()` |
| `MessageSeq` | integer | | a message's rowid (`rowid AS seq`), ≥ 0; 0 = before every message (a NULL delivery cursor) |
| `GitSha` | 40/64 hex, any case | lowercase | full ids only (abbreviations stop being unique); `shortSha()` for display |
| `BranchName` | string | | `git check-ref-format --branch` rules, checked without spawning git |
| `RepoPath` | `src\lib\x.ts`, `./src/x.ts/` | `src/lib/x.ts` | repo-relative; no `..`; **Windows-strict even on POSIX**: no `<>:"\|?*`, no segment ending in `.`/space, no `CON`/`NUL`/`COM1`… |
| `AbsolutePath` | `C:\work\repo`, `/home/dev/repo` | as given | absolute (win32 or POSIX), no NUL; a harness's cwd. Compare through `normalizeFsPath` |
| `NodeCommand` | `node`, `C:\Program Files\nodejs\node.exe` | trimmed, else as given | the bare word `node` (looked up on PATH) or an absolute path; `hub install --node` |
| `NodeVersion` | string | trimmed | `process.versions.node`: `24.18.0`, a suffix allowed; compared by major (`core/nodeVersion.ts`) |
| `ProjectId` | `D:\Dev\Repo\.git` | `d:\dev\repo\.git` (case folded on Windows only) | a repo's normalised common git dir, found by `projectOf` (`core/project.ts`) from the walk; null = no readable repo, and `sameProject(null, x)` is false |
| `SymbolName` | `buildSplitOrigin`, `HubError.constructor` | | identifier or dotted member path |
| `ResourceKind` | enum | | `db` `port` `process` `migration` `external` `other` |
| `ClaimTarget` | (object) | `{kind:'file'\|'dir', path}` · `{kind:'symbol', path, symbol}` · `{kind:'resource', resource, name}` | a port must be 1–65535 |
| `ClaimTargetString` | `src/a.ts` · `src/lib/` · `src/a.ts#fn` · `res:db/table` | ⇄ `ClaimTarget` | codec; `res:` is unambiguous because `:` can never occur in a `RepoPath` |
| `EpochMs` | integer | | the **only** stored time form (UTC ms) |
| `IsoTimestamp` | `2026-10-01T12:30:00Z` | ⇄ `EpochMs` | offset required (a zone-less time is ambiguous) |
| `TimestampInput` | epoch ms **or** ISO | `EpochMs` | for inputs that accept either |
| `duration({min,max})` | `"90s"` `"15m"` `"1h30m"` or ms | ⇄ `DurationMs` | bounds are per use and show in the error and the description |
| `ClaimTtl` / `QuestionWait` | duration | | 1m–8h (default 2h) / 30s–2h (default 15m) |
| `AskBlock` / `WaitTimeout` / `WaitPoll` | duration | | 1s–2m (default 30s) / 1s–24h (default 8h) / 100ms–10s |
| `MessageKind` | enum | | `question` (wants a reply, has a wait) · `notice` (FYI, never wakes) |
| `CloseReason` | enum | | `answered` · `withdrawn` · `superseded` |
| `DeliveryState` | enum | | `live` · `changed-since` · `obsolete` · `expired` · `resolved` · `sender-gone` (see design.md) |
| `TaskSummary` `ClaimReason` | string | trimmed | one line, ≤ 200 chars, no control characters |
| `MessageBody` | string | LF line endings, trimmed | ≤ 8000 chars; its **first line** is the digest subject (`messageSubject`) |
| `SqliteBool` | `0`/`1` | ⇄ `boolean` | any other value is corruption, not `false` |
| `jsonText(schema)` | TEXT | ⇄ validated value | invalid JSON is an issue, not a crash |

Operation inputs (`RegisterInput`, `SendMessageInput`, `AskInput`,
`ReplyInput`, `MessageRefInput`, `ReadMessagesInput`, `ClaimInput`,
`ReleaseInput`, `ListAgentsInput`, `TargetInput`, `TargetsInput`) combine these; each MCP tool
takes one of them as its schema. Cross-field rules live in the schema (`wait` only on a `question`),
while defaults that depend on other fields live in the operation.

## The schema library (`src/core/z`)

It replaced zod (2026-12-23) to keep the hub free of runtime dependencies. The
names follow zod's, but only what the datatypes use exists: add a method when a
datatype needs it, with a test in `z.test.ts`.

- **Normalise with `.overwrite()`.** There is no `transform`: it could not run
  backwards, and a codec encodes. `RepoPath` (inside `ClaimTargetString`)
  normalises with `overwrite` and validates with `superRefine`. An `overwrite`
  must be idempotent, because it runs when encoding too.
- **Rules run in order, and all of them report.** They are skipped only when
  the value has the wrong shape (`Issue.fatal`), so a rule may trust its type.
- **A codec's `encode` receives the domain schema's *input* type**
  (unbranded), because encoding runs that schema in reverse first. Type encode
  helpers against `z.input<…>`, as `formatTarget` does.
- **Decode failures inside a codec:** `ctx.addIssue({ message })`, then
  `return z.NEVER`. The same `ctx` as in `superRefine`.
- **`superRefine` keeps an object an object**, so it can sit in a
  `discriminatedUnion` (`ResourceTarget`). `extend` first, add rules after.
- **`z.toJsonSchema` shows the wire form** (draft-07): what `tools/list`
  sends. Codecs show the side a caller types, and `meta` / `describe` carry
  through `optional()`. `refine`, `superRefine` and `overwrite` are invisible in
  it, so their rules need a description.
- **An array's `max` is checked before its items**, so an oversized list costs
  nothing.
- **Row objects from `node:sqlite` have a null prototype**; `z.object`
  accepts them and strips unknown columns, so `SELECT *` is safe.

## Adding a datatype

1. Put it in the right `schemas/*.ts` file (or a new one, re-exported from
   `schemas/index.ts`), as `export const X = …brand<'X'>(); export type X = z.output<typeof X>;`.
2. Give each rule its own message that says what's expected.
3. Add a table-driven test of accepted inputs (→ canonical form) and
   rejected inputs (→ message substring). For a codec, add a round-trip test.
4. If it's a tool input, check that its JSON Schema carries the guidance an
   agent needs.
