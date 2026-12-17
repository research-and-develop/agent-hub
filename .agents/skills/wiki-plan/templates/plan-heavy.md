---
type: plan
title: {{TITLE}}
status: draft
created: {{YYYY-MM-DD}}
updated: {{YYYY-MM-DD}}
scope: [{{tag}}, {{tag}}]
related: []
---

# Plan: {{TITLE}}

<!-- STATUS CALLOUT: keep at the top and update as phases land. Replace with a
     COMPLETE block (date, branch, behaviour changes) only when everything is done. -->

> ## 🟢 ACTIVE
> One paragraph: which phases are `[x]`, what's in flight, what's blocked and why.

- **Created:** {{YYYY-MM}} · **design.md phase:** {{n}}
- **Goal:** {{the end state in 1–2 sentences}}
- **Why:** {{the motivation / what it unlocks}}
- **Behavioural contract:** {{invariants that must hold; what must NOT change}}

---

## Status legend

- `[ ]` not started
- `[/]` in progress (agent name + date in the task's Notes)
- `[x]` done: Acceptance met and `npm run ts-check` + `npm test` green
- `[!]` blocked (explain in Notes; name the blocking task id)

## Status dashboard

| Phase | Title | Tasks | State |
| ---: | --- | :---: | --- |
| 0 | {{Foundations}} | {{F1–F3}} | `[ ]` |
| 1 | {{...}} | {{...}} | `[ ]` |

Keep State in sync: the lowest state among the phase's tasks.

---

## How to use this plan (for agents)

**Ground rules:** follow `AGENTS.md` and the docs its "Read before you act"
table names. Don't restate them here.

**Coordination:**
- {{what blocks what}}
- {{which tasks may run in parallel vs must serialise}}
- {{touch only the files your task lists; claim them first}}
- {{human gates: things an agent cannot verify, e.g. a live test in a real harness}}

---

## Target architecture

<!-- OPTIONAL: module layout, key interfaces, data flow, schema changes.
     Delete if the change is mechanical. -->

---

## Phase 0 — {{name}}

> {{one-line purpose / gate}}

### `[ ]` F1 — {{task title}}
- **Depends on:** {{task ids or "—"}}
- **Files:** {{exact files this task may touch}}
- **Steps:** {{what to do, concretely}}
- **Acceptance:** {{verifiable criteria; ends with both gates green}}
- **Notes:** {{agent name + date + findings + commit sha}}

### `[ ]` F2 — {{task title}}
- **Depends on:** F1
- **Files:** {{...}}
- **Steps:** {{...}}
- **Acceptance:** {{...}}
- **Notes:**

---

## Phase — Docs & close-out

### `[ ]` D1 — Documentation
- **Depends on:** the tasks it documents
- **Files:** `docs/<topic>.md`, `docs/design.md` (phase status, decisions)
- **Steps:** capture "how it works now" with `wiki-doc`; cross-link this plan via
  `related:`. If no doc is warranted, mark done with the reason.
- **Acceptance:** doc created or updated; `related:` links both ways.
- **Notes:**

---

## Review notes

<!-- Filled by the attack passes (skill Step 2): angles, what changed, proofs. -->

- {{pass 1: angles → findings → fixed}}
- **Verdict:** {{ready for coding | blockers}}

## Risk register

- **{{risk}}** — {{why it's risky; how to de-risk or gate it}}

## Definition of done

- [ ] {{criterion}}
- [ ] Reference doc created or updated (via `wiki-doc`) and `related:`-linked, or "no doc needed" recorded with the reason.
- [ ] `npm run ts-check` and `npm test` green.
