---
type: audit
title: {{TITLE}}
status: open
created: {{YYYY-MM-DD}}
updated: {{YYYY-MM-DD}}
scope: [full]
related: []
---

# Codebase audit — {{TITLE}}

**Date:** {{YYYY-MM-DD}} · **Auditor:** {{agent name / harness}}
**Repo:** branch `{{branch}}` @ `{{sha}}`, version {{ver}}
**Scope:** {{trees covered: src/core, src/mcp, src/cli, adapters, scripts; N tools, N commands, N migrations}}

## Context (as found in code)

<!-- Confirm or correct the baseline in AUDIT-CHECKLIST.md: DB settings,
     liveness timings, adapters present, harness versions verified. -->

## How findings were validated

<!-- e.g. N parallel category specialists swept the tree; every Critical/High
     was re-read at the cited line. Tags: `verified` / `agent-reported`. -->

---

# Executive summary

<!-- What's strong, then the risk concentrated into 2–4 themes. -->

# Top {{N}} to fix first

1. {{item}} <!-- add "✅ DONE (date) — ..." as fixes land -->
2. {{item}}

# Systemic patterns

- **P1 — {{name}}.** {{root cause; which findings it spawns; the in-repo pattern to copy instead}}

---

# Findings

## CRITICAL

### C1 — {{title}} — `verified`
- **Severity:** Critical — {{impact + likelihood}}
- **Location:** `{{path:line}}`
- **What's wrong:** {{concrete defect}}
- **Why it matters:** {{failure scenario; interleaving for races}}
- **Fix:** {{specific remediation}}
  ```ts
  {{snippet}}
  ```
- **Confidence:** {{High/Medium/Low}} — {{what would raise it}}

## HIGH

### H1 — {{title}} — `verified` | `agent-reported`
- **Severity:** High — {{...}}
- **Location:** `{{path:line}}`
- **What's wrong:** {{...}}
- **Why it matters:** {{...}}
- **Fix:** {{...}}
- **Confidence:** {{...}}

## MEDIUM

### M1 — {{title}}
- **Location:** `{{path:line}}`
- **What's wrong:** {{...}}
- **Why it matters:** {{...}}
- **Fix:** {{...}}

## LOW / INFO

### L1 — {{title}}
- **Location:** `{{path:line}}`
- **What's wrong / note:** {{...}}
- **Fix:** {{...}}
