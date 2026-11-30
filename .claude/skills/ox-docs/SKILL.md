---
name: ox-docs
description: Sweep Ox's documentation against the rules in `AGENTS.md` ("Documentation"): each fact in the one document that owns it, no restatements, requirements that state outcomes rather than rendering, claims that match the code, and declarative text. Fixes the documents in place, proposes requirement changes for the user to approve, and writes a report in `agents/audits/`. Leaves the changes uncommitted. Never use it unless the user, or an agent acting on the user's request, invokes it.
argument-hint: "[scope: all documents, or named documents]"
---

Use this skill only when the user, or an agent acting on the user's request, invokes it. Never use it on your own initiative.

## Objective

Bring every document back within the rules in `AGENTS.md` ("Documentation"). Fix what the rules settle. Propose, and do not apply, each change to `docs/functional-requirements.md`, which the user owns. Write a report that lists what changed and the requirement text waiting on the user.

Edit only Markdown documents and the report. Change no code or tests. Do not commit, and do not start other agents.

## Scope

1. Run `git status`. If the checkout has uncommitted changes, stop and report them to whoever invoked the skill. Then read `<docs_scope> $ARGUMENTS </docs_scope>`. With no scope, sweep every document: `README.md`, `AGENTS.md`, `cmd/ox/web/AGENTS.md`, every file in `docs/` except `docs/screenshots`, and `.claude/skills/README.md` and each `SKILL.md`.
2. Read `AGENTS.md` ("Documentation") and note each document's owned facts. Read the documents in scope in full.

## Check

Check every document for each of these, and fix what you find:

3. **One owner per fact.** A fact stated in a document that does not own it is replaced with a link to the owner. A fact stated twice in one document keeps the place a reader looks first. When the owner lacks the fact, move it there; when the two statements disagree, check the code and keep the true one.
4. **Requirements state outcomes.** Each requirement passes the test in `AGENTS.md`: the user would report it broken in those words. Placement, styling, icons, button names and copy, timings and intervals, defaults, catalogs, protocol names, and internal states belong to the code. Write the shorter text that keeps the outcome, the limits the user hits, the data that survives, and the boundaries Ox keeps. Do not edit this document; record each change for the report, with old and new text.
5. **Claims match the code.** Check every concrete claim against the source: paths, file names, functions, flags, fields, methods, defaults, limits, lock order, and owners. Correct a wrong claim in a few words or delete it. Check the source map in `AGENTS.md` against the tree, and every relative link and anchor.
6. **Declarative text.** Each passage states what the project is and does, as if the right way were known from the start. Remove history ("now", "no longer", "previously", "was changed to"), correction narrative, warnings against approaches nobody takes, rationale that exists only to justify a detour, and statements of what something is not or lacks. Comments in code are out of scope.
7. **Within its scope.** A passage outside its document's owned facts moves to the owner or goes. A section nobody asked for, or that repeats the code, goes. Instructions for agents live in `AGENTS.md`, `cmd/ox/web/AGENTS.md`, and the skills, and a skill restates no rule `AGENTS.md` already gives; it links to it.

Delete rather than expand. A fix that makes a document longer needs a reason a reader would give.

## Finish

8. Run `make docs`, and check that the pre-commit hook would pass.
9. Read this skill's `assets/_template.md` and write the report in `agents/audits/`, named `YYYY-MM-DD-docs.md`.
10. Give the final response and stop.

## Final response

Reply in the form below and nothing else.

```markdown
One or two sentences: what was wrong, and how many lines the documents lost.

| Document | Fixed | Kind |
| -------- | ----- | ---- |
| `docs/architecture.md` | 6 | Restated protocol, stale owner |

**Requirement changes awaiting approval:** N, in the report.

**Report:** `agents/audits/YYYY-MM-DD-docs.md`
```
