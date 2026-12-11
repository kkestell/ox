---
name: ox-audit-docs
description: >-
  Audit Ox's documentation against the rules in `AGENTS.md` ("Docs"): each document teaching its reader what its frontmatter says it is for, at the reader's level, with each fact in the one document that owns it, declarative text, and claims that match the code. Rewrites a document that fails its reader, fixes the rest in place, proposes new documents for content with no home, and writes a report in Ox's records directory. Leaves the changes uncommitted. Never use it unless the user invokes it or explicitly asks for it.
argument-hint: "[scope: all documents, or named documents]"
---

Use this skill only when the user invokes it or explicitly asks for it. Never use it on your own initiative.

## Objective

Bring every document back within the rules in `AGENTS.md` ("Docs"). A document is measured by what its reader learns from it. One can be true sentence by sentence and still fail, when code narration, benchmark figures, and history crowd out what the reader came to learn. Find those failures first. They matter more than any wrong detail.

Edit only Markdown documents and the report. Change no code or tests. Do not commit, and do not start other agents.

Write the report in `audits/docs/` in Ox's records directory, `${XDG_STATE_HOME:-$HOME/.local/state}/ox/agents/`, which every checkout shares.

## Scope

1. Run `git status` and note any uncommitted changes, so the report separates them from yours. Then read `<docs_scope> $ARGUMENTS </docs_scope>`. With no scope, audit every document: `README.md`, `AGENTS.md`, every Markdown file in `docs/`, and `skills/*/SKILL.md`.
2. Read `AGENTS.md` ("Docs") and the frontmatter of every document in `docs/`: `covers` states what a document is about, and `does_not_belong` lists what stays out of it, naming where each kind of content goes when it has a home. The frontmatter is the user's decision; keep it as it is, and report one the code or the documents show to be wrong. For each document in scope, write one sentence naming its reader and what that reader should come away with, from its `covers`. Then read the documents in full.

## Judge each document whole

3. Read each document as its reader, with that sentence in hand:
   - **Purpose.** It answers the reader's main questions, the ones its `covers` names, early and in an order they can follow.
   - **Level.** It stays at the reader's level. Narration of functions, fields, and lock steps the reader would get from the code, constants and thresholds the code holds, measurements and benchmark figures, and how something came to be all sit below it. In a document about the system's design, a sentence that rewriting one component behind the same interfaces would make false describes that component, not the design, and goes. Function names and file-by-file listings are an inventory of the code, not an account of its design.
   - **Exclusions.** It holds nothing its `does_not_belong` lists. Check every passage against that list.
   - **Accretion.** It has not grown a paragraph per past change or review: one area swollen with detail while the rest stays thin, sections that each answer one incident, rules restated wherever they were once broken.
4. When a document fails any of these, rewrite it; trimming the old text keeps its structure and its failure. Write the reader's questions down as the outline. Draft each section from its `covers` and the code to answer its question, without the old document open. Only then read the old document for facts the reader needs that the draft lacks, and add those. Every section answers one of the questions, and a fact that answers none goes. Keep the anchors other documents link to, or update those links. The rewrite is the fix.

## Fix the rest

Check every document for each of these, and fix what you find:

5. **One owner per fact.** A fact stated in a document that does not own it is replaced with a link to the owner. A fact stated twice in one document keeps the place a reader looks first. When the owner lacks the fact, move it there; when the two statements disagree, check the code and keep the true one. A fact no document covers does not move to the nearest document: delete it when the code already states it, and otherwise propose a home for it, as step 8 describes.
6. **Declarative text.** Each passage states what the project is and does, as if the right way were known from the start. Remove history ("now", "no longer", "previously", "was changed to", "an earlier"), correction narrative, warnings against approaches nobody takes, rationale that exists only to justify a detour, and statements of what something is not or lacks. Comments in code are out of scope.
7. **Within its scope.** A passage outside its document's `covers`, or of a kind its `does_not_belong` lists, moves to the home that list names; with no home, it gets a proposal as step 8 describes when a reader needs it, and goes otherwise. A section nobody asked for, or that repeats the code, goes. Instructions for agents live in `AGENTS.md` and the skills, and a skill restates no rule `AGENTS.md` already gives; it links to it.
8. **Missing homes.** When a reader needs content that no document's `covers` fits, or that every fitting document's `does_not_belong` excludes, propose a new document rather than forcing the content into the nearest one. Propose a split the same way when one document's `covers` joins jobs for different readers. Leave the passages where they are, and write the proposal in the report: the new document's path, its reader, its `covers` and `does_not_belong`, the passages that would move into it, and why no existing document fits. Propose only for content a reader needs that the code does not already state. Do not create the document; the user decides.
9. **Claims likely to be stale.** Check the claims most likely to be wrong: those about code that changed after the document last did (compare `git log` of each), and those a passage you rewrite depends on. Check every relative link and anchor with a script. Spend no effort confirming claims nothing gives reason to doubt, and do not report claims that were right.

Delete rather than expand. A change that makes a document longer needs a reason its reader would give.

## Finish

10. Run `make format-docs`.
11. Read this skill's `assets/_template.md` and write the report in `audits/docs/`, creating the directory if it does not exist, named `YYYY-MM-DD-NNN-slug.md` with the next sequence for the day.
12. Give the final response and stop.

## Final response

Reply in the form below and nothing else.

```markdown
One or two sentences: what was wrong, and how many lines the documents lost.

| Document                   | Change    | Kind                                      |
| -------------------------- | --------- | ----------------------------------------- |
| `docs/example.md`          | Rewritten | Code narration, history                   |
| `docs/other.md`            | 2 fixes   | Restated protocol, duplicated within file |

**Proposed documents:** `docs/dev/new.md`, for whom and what it would cover, and the passages that would move into it. Or `None.`

**Report:** `~/.local/state/ox/agents/audits/docs/YYYY-MM-DD-NNN-slug.md`
```
