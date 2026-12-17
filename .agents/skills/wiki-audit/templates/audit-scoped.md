---
type: audit
title: {{TITLE}}
status: open
created: {{YYYY-MM-DD}}
updated: {{YYYY-MM-DD}}
scope: [{{tag}}, {{tag}}]
related: []
---

# Audit report — {{TITLE}}

**Date:** {{YYYY-MM-DD}} · **Auditor:** {{agent name / harness}} · **Branch audited:** `{{branch}}` @ `{{sha}}`
**Scope:** {{the subsystem / commits / callers reviewed}} · **Checklist categories:** {{numbers}}
**Method:** {{code review; two-agent interleavings written out; real-process reproduction? file:line refs are as of {{sha}} and may drift.}}

Severity meaning: **HIGH** = {{lost or wrong coordination state: a claim granted twice, a question lost, another agent's traffic leaked, a broken protocol channel}} · **MEDIUM** = {{needs unusual but possible timing or input, or a trap agents will hit}} · **LOW** = polish / error text.

---

## 1. Verified working (no action needed)

<!-- What you checked and confirmed correct, with the paths and interleavings
     you traced. Shows the audit was thorough. -->

- {{confirmed behaviour}}

## 2. Findings

<!-- Most severe first. When fixed, prepend "✅ FIXED {{date}} — <what changed>"
     to the title line; when ALL are closed, set status: resolved. -->

### 🔴 HIGH

#### H1 — {{one-line defect}} — `verified` | `agent-reported`
- **Where:** `{{path}}` (`~L{{xx}}`)
- **Defect:** {{what the code does vs what it must do}}
- **Scenario:** {{trigger → wrong outcome; for races, the interleaving of agent A and agent B}}
- **Suggested fix:** {{specific remediation}}
- **Acceptance:** {{the test that proves it fixed, e.g. a sharedHub() case}}

### 🟠 MEDIUM

#### M1 — {{...}}
- **Where:** {{...}}
- **Defect:** {{...}}
- **Scenario:** {{...}}
- **Suggested fix:** {{...}}
- **Acceptance:** {{...}}

### 🟡 LOW

#### L1 — {{...}}
- **Where:** {{...}}
- **Defect:** {{...}}
- **Suggested fix:** {{...}}
