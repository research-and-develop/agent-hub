---
type: reference
title: Documentation wiki — conventions
updated: 2026-12-21
scope: [docs, skills]
related: []
---

# Documentation wiki — conventions

The spec for committed plans, audits and reference docs under `docs/`. The
`wiki-plan`, `wiki-audit` and `wiki-doc` skills are built against it.

## Three layers

| Layer | What it is | Where |
| --- | --- | --- |
| **Rules** | What every task needs | [`AGENTS.md`](../AGENTS.md) |
| **Procedures** | Reusable "how to do X" | skills in `.agents/skills/` (see [Skills](#skills)) |
| **Wiki** | Plans, audits, references | `docs/**` |

A plan or audit **links** to `AGENTS.md` and the docs it names; it never
restates their rules.

## Artifact types

| Type | Purpose | Lives in | Filename |
| --- | --- | --- | --- |
| **plan** | Forward-looking, task-tracked implementation plan | `docs/plans/YYYYMM/` | `plan-YYYYMMDD-<slug>.md` |
| **audit** | Point-in-time review; findings tracked to resolution | `docs/audits/YYYYMM/` | `audit-YYYYMMDD-<slug>.md` |
| **reference** | Evergreen "how it works now" | `docs/` (flat) | `<topic>.md` |

An audit surfaces issues → a plan fixes them (`related:` links them) → a
reference doc keeps the durable knowledge. A plan is transient and is never
the documentation.

- **Every filename under `docs/` is lowercase kebab-case** (`claude-code-adapter.md`,
  `plan-20261217-claude-code-adapter.md`); skill names are kebab-case too.
- Plans and audits are filed by the **month** of their date (`20261217` →
  `audits/202612/`). `<slug>` is short lowercase kebab-case. The date is
  repeated in the filename so a pasted path describes itself.
- **The filename without `.md` is the artifact's id.** `related:` lists ids,
  never paths.
- [`design.md`](design.md) stays the architecture reference; the phase plan
  in it is the roadmap. A new plan covers one piece of work within it.

## Frontmatter

Scalars (`key: value`) and inline arrays (`key: [a, b]`) only: no block
lists, no nesting.

| Key | Applies to | Notes |
| --- | --- | --- |
| `type` | all | `plan` \| `audit` \| `reference` |
| `title` | all | human title |
| `status` | plan, audit | see below; references have none |
| `created` | plan, audit | `YYYY-MM-DD` |
| `updated` | all | `YYYY-MM-DD`; bump on every edit |
| `scope` | all | subsystem tags, e.g. `[claims, messages, mcp]` |
| `related` | all | artifact ids |

## Status

| Plans | Meaning |
| --- | --- |
| `draft` | being designed; not executing |
| `active` | being executed |
| `blocked` | stalled; the reason and the blocker are named inside |
| `complete` | done: acceptance met, both gates green, its doc task done or waived |
| `superseded` | replaced; the successor is in `related:` |

| Audits | Meaning |
| --- | --- |
| `open` | findings outstanding |
| `resolved` | every finding closed |
| `superseded` | replaced by a later audit |

Audit findings are closed inline (`✅ FIXED 2026-12-17 — <what changed>`).
A completed plan stays where it is, with `status: complete`.

## Finding artifacts

There is no generated index. Search the frontmatter:

```sh
grep -rl '^status: active' docs/plans   # plans in flight
grep -rl '^status: open' docs/audits    # audits with open findings
grep -rh '^title:' docs/plans docs/audits
```

## Skills

Skills follow the open `SKILL.md` format. The **only** full copy of each
lives in `.agents/skills/<name>/`, which Codex, Gemini CLI and OpenCode read.
Claude Code reads only `.claude/skills/`, and symlinks are unreliable on
Windows, so `.claude/skills/<name>/SKILL.md` is a **stub**: the same
frontmatter, and a body that sends the agent to the full skill.

- Edit only the `.agents/skills/` copy. If you change `name` or
  `description`, copy the frontmatter block to the stub.
- Guard: `src/guards/skills.test.ts` fails if a stub is missing, its
  frontmatter differs, it does not point at its skill, or a link inside a
  skill does not resolve.
