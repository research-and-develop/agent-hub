---
name: wiki-audit
description: >-
  Scope, run, and record a rigorous codebase audit into docs/audits/. Use
  whenever the user wants a review/audit of code for bugs, concurrency,
  data-integrity, protocol or logic flaws: "audit X", "review the claims /
  messages / delivery code", "is this safe/correct", "check for bugs before we
  ship", "security review". Interviews the scope, pulls the matching slice of
  the master checklist, fans out adversarial specialists, verifies findings, and
  writes a committed findings report with severity ranking and resolution
  tracking. Trigger even without the word "skill".
---

# Run and record an audit

Audits are committed under `docs/audits/YYYYMM/`. The spec is
[`docs/wiki-conventions.md`](../../../docs/wiki-conventions.md); the category
catalog is [`AUDIT-CHECKLIST.md`](AUDIT-CHECKLIST.md) next to this file. An
audit is a **living document**: findings are tracked to resolution inside it.

## Posture (non-negotiable)

Audit adversarially. **Assume something is wrong until you have verified it is
not.** Trace each path end to end (tool args → `defineTool` → core operation →
transaction → rows → result) rather than judging files in isolation. For
concurrency, write out the interleaving of two agents. Where you can't verify a
concern from the code, say so and name what you'd need. Never invent file
contents or line numbers.

## Step 1 — Interview the scope

1. **What to audit**, mapped to checklist categories:

   | Focus | Categories |
   | --- | --- |
   | `concurrency` | 1 schema & queries · 2 transactions · 3 sessions & liveness |
   | `messaging` | 4 messages & delivery · 7 untrusted agent input |
   | `claims` | 5 claims & targets · 2 transactions |
   | `protocol` | 6 boundaries · 7 untrusted input · 10 error handling |
   | `adapters` | 6 · 7 · 8 processes & Windows · 9 cost per call |
   | `platform` | 8 · 12 dependencies & build |
   | `testing` | 11 tests & guards |
   | `full` | all 12 |

2. **What surface**: the whole tree, one subsystem, or a branch / commit /
   diff. Stamp the branch and short sha in the header.

Template: `templates/audit-scoped.md` for a feature or diff,
`templates/audit-full.md` for the whole tree or several subsystems.

## Step 2 — Run it (fan out, then converge)

Beyond a tiny scope, **fan out one specialist per category** in parallel (the
Agent tool, or your harness's equivalent). Each sweeps its category over the
surface and reports `file:line` findings. For a small review, work inline.

Optionally, reproduce with real processes: two `dist/mcp.js` servers on one
temporary hub file (`AGENT_HUB_DB`), or a test through `sharedHub()`. Never
point an experiment at a hub other agents are using.

## Step 3 — Verify before you report

A sweep produces candidates, not conclusions. **Re-read every Critical/High
finding at its cited line yourself** and tag each one:

- `verified`: you re-opened the exact code and confirmed it.
- `agent-reported`: a sweep flagged it and you did not re-open it (lower confidence).

Drop or downgrade anything that doesn't survive a second read. Group findings
with a shared root cause under "Systemic patterns".

## Step 4 — Write the report

- **Path:** `docs/audits/YYYYMM/audit_YYYYMMDD_<slug>.md`.
- Frontmatter: `type: audit`, `title`, `status: open`, `created`/`updated` =
  today, `scope`, `related` (the plan that fixes it, if any).
- Follow the template: header, severity meaning, **"Verified working (no
  action needed)"**, then findings ranked most severe first. Each finding: the
  defect, a realistic trigger → failure scenario, a specific fix, and the test
  that closes it.

## Tracking findings to resolution

As fixes land (often through a `wiki-plan` plan), mark each finding in place,
`✅ FIXED {{date}} — <what changed>`, and keep "Top N to fix first" current.
When **every** finding is closed, set `status: resolved` and bump `updated`.

## Reminders

- The output goes in `docs/`, never a scratchpad.
- Correctness and safety over style. If a category is solid, say so briefly
  rather than inventing concerns.
- Don't commit unless the user asks.
