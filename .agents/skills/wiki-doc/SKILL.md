---
name: wiki-doc
description: >-
  Author or update an evergreen reference doc under docs/. Use when documenting how a
  feature or subsystem works: "document X", "write docs for", "update the docs", "explain
  how X works in the docs", or when a plan's documentation task needs writing. Produces a
  committed reference doc (docs/<topic>.md) with frontmatter, evergreen "how it works now"
  content (not a changelog), cross-linked to its plan/audit. Trigger even without the
  word "skill".
---

# Author a reference doc

Reference docs are the evergreen layer: the durable "how it works **now**",
committed flat at `docs/<topic>.md`. The spec is
[`docs/wiki-conventions.md`](../../../docs/wiki-conventions.md). Examples of the
target style: [`docs/datatypes.md`](../../../docs/datatypes.md),
[`docs/development.md`](../../../docs/development.md).

## What a reference doc is, and is not

- **Is:** how the subsystem behaves today: the mechanism, the contracts other
  code relies on, the gotchas, where the code lives. Written so an agent can
  act without re-deriving it from source.
- **Is not:** a changelog or a plan. "We changed X to Y" becomes "X works like
  Y". The transition story belongs in the plan.

## Where it goes

- **A design decision or its reason** (why the hub works this way, what was
  rejected): [`docs/design.md`](../../../docs/design.md), in the right section.
- **A datatype or codec rule:** [`docs/datatypes.md`](../../../docs/datatypes.md).
- **How to work on the code** (testing, migrations, tools, hooks,
  dependencies): [`docs/development.md`](../../../docs/development.md).
- **A rule every task needs:** one to three lines in `AGENTS.md`, linking the
  detail. Costly-to-break rules only; everything else goes in a doc.
- **A subsystem big enough for its own page** (an adapter, the delivery path):
  a new `docs/<topic>.md`, plus a row in the `AGENTS.md` "Read before you act"
  table if an agent must read it before a kind of change.

If a doc on the topic exists, edit it in place; never add a second one.

## Authoring

- **Frontmatter** (new docs): `type: reference`, `title`, `updated` = today,
  `scope`, `related` (plan or audit ids). No `status`.
- **Verify against current code** this session. Cite `file:line` where it helps
  navigation, but describe behaviour, not a snapshot.
- **Measured facts carry a date and version** ("confirmed 2026-10-02, Codex
  0.150.1"): harness behaviour changes between releases.
- **Link, don't restate** rules from `AGENTS.md` or another doc.
- Start a new doc from `templates/reference-doc.md`; drop sections that don't apply.

## Close out

- Check every link and anchor you added resolves.
- If you moved text out of a file, grep for references to the old location.
- If this satisfies a plan's documentation task, flip that task and make
  `related:` link both ways.
- Don't commit unless the user asks.
