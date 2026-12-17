---
name: wiki-plan
description: >-
  Brainstorm and author (or update) a tracked implementation plan under
  docs/plans/. Use whenever the user wants to plan work before building: "let's
  plan X", "write a plan for", "make a plan", "turn this into a plan", "how should
  we approach X", or to update the status/progress/notes of an existing plan.
  Produces a committed plan with frontmatter, picking a heavy (multi-phase,
  multi-agent) or light (single-track) template by scope. Trigger even without
  the word "skill".
---

# Author a tracked plan

Plans are committed under `docs/plans/YYYYMM/`. The spec is
[`docs/wiki-conventions.md`](../../../docs/wiki-conventions.md); this skill is
how to produce a plan that conforms. The roadmap is the phase plan in
[`docs/design.md`](../../../docs/design.md#phases): a plan covers one piece of
it, and says which phase.

## Step 0 — Brainstorm first. Do NOT open with a file.

A plan is the output of a design conversation, not the start of one.

1. Understand the task, the current behaviour and why it matters. Read the
   relevant code and cite `file:line`.
2. Surface the real decisions and **get the user to confirm the load-bearing
   ones**: schema shape and migration, new tool vs new argument, delivery
   level per harness, what runs inside a write transaction, what a hook may
   cost per call. They become "Decisions (confirmed with user)", which stops a
   later agent from re-opening settled calls.
3. If the user counter-proposes, converge in chat **before** editing the file.
4. Decide the **documentation impact**: a new or changed reference doc in
   `docs/`, a `docs/design.md` decision, or explicitly "no doc needed" (and
   why).

Write the file only once the shape is agreed.

## Step 1 — Heavy or light?

| | **Light** (`templates/plan-light.md`) | **Heavy** (`templates/plan-heavy.md`) |
| --- | --- | --- |
| Shape | Problem / Decisions / Changes / Order | + status callout, phase dashboard, per-task Depends/Files/Steps/Acceptance/Notes, risk register, definition of done |
| Fits | One focused change, one agent | Multi-phase, parallel agents, dependencies, days or weeks |

When unsure, start light; it can be promoted later.

## Step 2 — Create the file

- **Path:** `docs/plans/YYYYMM/plan_YYYYMM_<slug>.md` (today's month; create
  the folder if missing).
- Fill the frontmatter: `type: plan`, `title`, `status: draft`,
  `created`/`updated` = today, `scope`, `related` (ids, never paths).
- **Link, don't restate.** For anything `AGENTS.md` or its "Read before you
  act" docs already cover (migrations, tools, hooks, datatypes, tests), point
  there. The plan carries only the decisions and steps unique to this work.
- Heavy plans: list exact **Files** per task, so parallel agents can claim
  them and stay out of each other's way.
- Set `status: active` once execution starts.

## Step 3 — Adversarial self-review before handing back

Run this **unprompted**, then give an explicit verdict.

- **Sweep for missed surfaces.** Grep for the same rule, literal or enum the
  plan changes elsewhere (`src/core`, `src/mcp`, `src/cli`, adapters, docs).
  Name the surfaces swept and found clear.
- **Verify claims against code, not memory.** Any "X is the only caller" or
  "Y can't happen" must be checked this session; pin the proof (`file:line`).
- **Hunt side effects:** other agents' processes running an older build
  against the same DB (`SCHEMA_TOO_NEW`), work moved inside a write
  transaction, hook latency, Windows paths and process lifetimes, tests that
  encode the old behaviour.
- **Fold findings in**, then end the handoff with *ready for coding* or the
  concrete blockers.

## Documentation is a deliverable

- **Heavy:** a `Documentation` task in the final phase and a definition-of-done
  checkbox.
- **Light:** a documentation step in **Order**, just before the gates.

Write it with the `wiki-doc` skill and cross-link plan ↔ doc via `related:`.
If the brainstorm concluded "no doc needed", the task still appears, marked
done with that reason.

## Updating an existing plan

- Flip task markers (`[ ] [/] [x] [!]`) and keep each **Notes** line honest:
  agent name, date, what happened; a blocker names the blocking task id. A task
  is `[x]` only when its Acceptance passes **and** `npm run ts-check` and
  `npm test` are green.
- Heavy: keep the dashboard's State column (lowest state among the phase's
  tasks) and the top callout in sync.
- Bump `updated`. Flip `status: complete` only when acceptance is met, both
  gates are green and the documentation task is done or waived. When a plan
  completes a phase, mark the phase in `docs/design.md` too.

## Reminders

- Plans live in `docs/`, never in a scratchpad or `tmp/`.
- Don't commit unless the user asks; keep a plan commit to its `docs/` files.
