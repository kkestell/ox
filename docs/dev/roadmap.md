---
covers: >-
  Larger design directions under discussion that span several components and
  aren't yet decided: the problem each one addresses and the questions it has
  to answer.
does_not_belong:
  - >-
    Decided behavior. It belongs in the document that owns it, such as
    `architecture.md` or `protocol.md`.
  - >-
    Individual features and defects. They live in GitHub issues labeled
    `enhancement` and `bug`.
  - >-
    Schedules, owners, and progress tracking.
---

# Roadmap

## Data-driven harness capabilities

Clients learn what a harness can do in several separate ways, and some of them
are global rather than per harness. `harness/list` reports one `commands` list
for every harness, so `/compact` is offered on `agy` even though the ACP harness
refuses it: ACP has no compaction request, and Ox emulates only `/clear`, by
starting a new ACP session. Other capabilities are reported per harness but
piecemeal, such as `skills`, and models with or without effort levels.

The direction is an abstract harness interface whose capabilities are data: each
harness declares what it supports, `oxd` reports that through `harness/list`,
and clients offer only what is declared, with no knowledge of particular
harnesses.

Open questions:

- Which capabilities belong in the declaration: built-in commands, skills,
  effort, permission modes, images, context and usage reporting, or interrupting
  a turn.
- Whether an ACP agent's own advertised slash commands, such as a native
  compaction command, pass through as capabilities.
- How the declaration evolves without breaking older clients.
