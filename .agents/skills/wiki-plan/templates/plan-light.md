---
type: plan
title: {{TITLE}}
status: draft
created: {{YYYY-MM-DD}}
updated: {{YYYY-MM-DD}}
scope: [{{tag}}, {{tag}}]
related: []
---

# Plan — {{TITLE}}

Date: {{YYYY-MM}} · Phase: {{design.md phase}} · Scope: {{one-line scope}}

## Problem

<!-- What's broken or missing, and why it matters. Ground it in current
     behaviour with file:line references. State what is assumed today and where
     that assumption breaks. -->

## Decisions (confirmed with user)

<!-- The most important section: each choice locked in during brainstorming,
     WITH its reason. -->

- **{{decision}}:** {{what was decided + why}}

## Key finding

<!-- OPTIONAL: a non-obvious discovery that reshapes the work. Delete if none. -->

## Changes

<!-- Numbered, executable top to bottom. Each item names the exact files and
     the concrete edit. Link the AGENTS.md "Read before you act" docs instead of
     restating their rules. -->

### 1. {{area}} (`{{path}}`)
- {{edit}}

### 2. {{area}} (`{{path}}`)
- {{edit}}

## Order

<!-- Put the riskiest, most load-bearing change first when it de-risks the rest. -->

1. {{step}}
2. {{step}}
3. Create or update the reference doc with `wiki-doc` (or record "no doc needed" and why).
4. `npm run ts-check` and `npm test` green before handing back.

## Out of scope / notes

- {{what this deliberately does not do; follow-ups}}

## Review notes

<!-- Filled by the attack passes (skill Step 2): angles, what changed, proofs. -->

- {{pass 1: angles → findings → fixed}}
- **Verdict:** {{ready for coding | blockers}}
