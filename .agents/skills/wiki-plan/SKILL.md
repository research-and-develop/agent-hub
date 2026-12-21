---
name: wiki-plan
description: >-
  Brainstorm, write, harden or update a tracked implementation plan in
  docs/plans/. Use whenever the user wants to plan work before building: "let's
  plan X", "write a plan for", "how should we approach X", "attack this plan",
  or to update a plan's status or notes. Writes a committed plan from a heavy
  (multi-phase, multi-agent) or light (single-track) template, then attacks it
  from several angles until it is ready for coding. Trigger even without the
  word "skill".
---

# Author a tracked plan

Spec: [`docs/wiki-conventions.md`](../../../docs/wiki-conventions.md). A plan
covers one piece of the roadmap in
[`docs/design.md`](../../../docs/design.md#phases) and names its phase.

## Step 0 — Brainstorm first. Do NOT open with a file.

1. Understand the task, the current behaviour and why it matters. Read the
   code; cite `file:line`.
2. Surface the real decisions and **get the user to confirm the load-bearing
   ones**: schema and migration, new tool vs new argument, delivery level per
   harness, what runs inside a write transaction, hook cost per call. They
   become "Decisions (confirmed with user)", so no later agent re-opens them.
3. If the user counter-proposes, converge in chat **before** editing the file.
4. Decide the documentation impact: a reference doc, a `docs/design.md`
   decision, or "no doc needed" and why.

## Step 1 — Write it

- **Light** (`templates/plan-light.md`): one focused change, one agent.
  **Heavy** (`templates/plan-heavy.md`): phases, parallel agents,
  dependencies, days or weeks. Unsure? Light; promote it later.
- **Path:** `docs/plans/YYYYMM/plan-YYYYMMDD-<slug>.md` (today's date; the folder is its month).
  Frontmatter: `status: draft`, `created`/`updated` today, `related` as ids.
- **Link, don't restate** anything `AGENTS.md` or its "Read before you act"
  docs cover. The plan holds only what is unique to this work.
- Heavy: exact **Files** per task, so parallel agents can claim them.
- Keep the template's documentation task (heavy D1, light Order step); write
  the doc with `wiki-doc`. "No doc needed" stays in, marked done with why.

## Step 2 — Attack it until it is robust

When the draft is ready, attack it from different angles, **unprompted**. Fix
what each pass finds, then attack again: fixes create new flaws. Stop only when
a full pass across every angle finds nothing new.

| Angle | Ask |
| --- | --- |
| Missed surfaces | Grep the rule, literal or enum it changes across `src/`, adapters and docs. Is every copy covered? |
| Unverified claims | Is each "only caller" / "can't happen" proven this session at `file:line`? |
| Two agents at once | Interleave two agents on every write path. Any check-then-write outside one transaction? |
| Failure and edge cases | Crash mid-step, busy DB, dead session, empty or huge input, expired TTL? |
| Compatibility | An older build on the same DB (`SCHEMA_TOO_NEW`), migration order, other harnesses? |
| Platform and cost | Windows paths and processes, encodings, hook latency, git inside a transaction? |
| Testability | Can each Acceptance be checked by a test, with nothing left to taste? |
| Order and scope | Riskiest step first? Parallel tasks disjoint? Anything simpler or not needed? |

- **Heavy plans:** fan out one subagent per angle with the plan and the code,
  not your reasoning, so they are not anchored on your view. Re-read every
  finding yourself before folding it in.
- Record the result in **Review notes**: angles run, what changed, proofs
  pinned. A risk you can't remove goes in the risk register.
- End with a verdict: **ready for coding**, or the concrete blockers and the
  decision you need from the user.

## Updating an existing plan

- Set `status: active` when execution starts.
- Flip task markers per the template legend; keep each **Notes** line honest
  (agent, date, what happened, blocking task id). `[x]` needs its Acceptance
  met and `npm run ts-check` + `npm test` green.
- Heavy: keep the dashboard State column and the top callout in sync.
- Bump `updated`. `status: complete` needs acceptance met, both gates green and
  the doc task done or waived; then mark the phase in `docs/design.md`.
- A design change mid-plan gets its own attack pass (Step 2) before coding
  resumes.

Plans live in `docs/`, never a scratchpad. Don't commit unless asked.
