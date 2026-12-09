---
name: ox-audit-docs
description: Audit Ox's documentation against the rules in `AGENTS.md` ("Docs"): each fact in the one document that owns it, no restatements, claims that match the code, and declarative text. Fixes the documents in place and writes a report in `.agents/audits/docs/`. Leaves the changes uncommitted. Never use it unless the user invokes it or explicitly asks for it.
argument-hint: "[scope: all documents, or named documents]"
---

Use this skill only when the user invokes it or explicitly asks for it. Never use it on your own initiative.

## Objective

Bring every document back within the rules in `AGENTS.md` ("Docs"). Fix what the rules settle, and write a report that lists what changed.

Edit only Markdown documents and the report. Change no code or tests. Do not commit, and do not start other agents.

## Scope

1. Run `git status` and note any uncommitted changes, so the report separates them from yours. Then read `<docs_scope> $ARGUMENTS </docs_scope>`. With no scope, audit every document: `README.md`, `AGENTS.md`, every Markdown file in `docs/`, and `skills/*/SKILL.md`.
2. Read `AGENTS.md` ("Docs") and note each document's owned facts. Read the documents in scope in full.

## Check

Check every document for each of these, and fix what you find:

3. **One owner per fact.** A fact stated in a document that does not own it is replaced with a link to the owner. A fact stated twice in one document keeps the place a reader looks first. When the owner lacks the fact, move it there; when the two statements disagree, check the code and keep the true one.
4. **Claims match the code.** Check every concrete claim against the source: paths, file names, functions, flags, fields, methods, make targets, defaults, limits, lock order, and owners. Correct a wrong claim in a few words or delete it. Check every relative link and anchor.
5. **Declarative text.** Each passage states what the project is and does, as if the right way were known from the start. Remove history ("now", "no longer", "previously", "was changed to"), correction narrative, warnings against approaches nobody takes, rationale that exists only to justify a detour, and statements of what something is not or lacks. Comments in code are out of scope.
6. **Within its scope.** A passage outside its document's owned facts moves to the owner or goes. A section nobody asked for, or that repeats the code, goes. Instructions for agents live in `AGENTS.md` and the skills, and a skill restates no rule `AGENTS.md` already gives; it links to it.

Delete rather than expand. A fix that makes a document longer needs a reason a reader would give.

## Finish

7. Run `make format-docs`.
8. Read this skill's `assets/_template.md` and write the report in `.agents/audits/docs/`, named `YYYY-MM-DD-NNN-slug.md` with the next sequence for the day.
9. Give the final response and stop.

## Final response

Reply in the form below and nothing else.

```markdown
One or two sentences: what was wrong, and how many lines the documents lost.

| Document                    | Fixed | Kind                           |
| --------------------------- | ----- | ------------------------------ |
| `docs/dev/architecture.md`  | 6     | Restated protocol, stale owner |

**Report:** `.agents/audits/docs/YYYY-MM-DD-NNN-slug.md`
```
