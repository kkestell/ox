---
name: ox-audit-docs
description: >-
  Audit Ox's documentation against AGENTS.md and the needs of each audience: users operating Ox, developers changing it, and agents following instructions. Fixes the documents, proposes homes for missing coverage, and writes a report in Ox's records directory. Leaves the changes uncommitted. Never use it unless the user invokes it or explicitly asks for it.
argument-hint: "[scope: all documents, or named documents]"
---

Use this skill only when the user invokes it or explicitly asks for it. Never use it on your own initiative.

## Objective

Judge each document by what its reader can understand and do after reading it. A document can be true sentence by sentence and still leave the reader unable to act. Find those failures first. Cut distractions and fill gaps; success is not a smaller line count.

Edit only Markdown documents and the report. Change no code or tests. Do not commit, and do not start other agents.

Write the report in `audits/docs/` in Ox's records directory, `${XDG_STATE_HOME:-$HOME/.local/state}/ox/agents/`, which every checkout shares.

## Scope

1. Run `git status` and inspect any existing changes so you can distinguish them from yours. Read `<docs_scope> $ARGUMENTS </docs_scope>`. List the files in scope from the checkout. With no scope, include all the paths below. Use the audience label for the path throughout the audit, report, and reply.

   | Audience  | Paths                                                        |
   | --------- | ------------------------------------------------------------ |
   | User      | `README.md` and all Markdown under `docs/` except `docs/dev/` |
   | Developer | `CONTRIBUTING.md` and all Markdown under `docs/dev/`          |
   | Agent     | `AGENTS.md` and `skills/*/SKILL.md`                           |

2. Read the checkout's [Docs rules](../../AGENTS.md#docs) and the frontmatter of every document in `docs/`. Treat `covers` and `does_not_belong` as the user's decision. Report conflicts rather than editing the frontmatter. For each document in scope, identify a concrete task or question from `covers` or the document's role. Be specific about the reader's situation: configuring Ox is a user task even when it involves editing JSON. Then read the documents in full.

## Judge each document as its reader

Follow the reader's task across document boundaries. At each handoff, check that the next document starts where the previous one left off. A working link to the wrong answer is still a gap. The questions below are tests, not required sections.

### User

Can someone who has never read the source find the feature, decide whether to use it, and predict what will happen? Walk through the task using only the guide and its links. Look for missing prerequisites, unexplained choices, steps the reader cannot locate in the interface, and outcomes they cannot recognize. Explain consequential limits, defaults, failure states, and how to recover where relevant. Use the names Ox shows. Keep implementation details out.

Use an example when it makes a choice or action concrete. Where a screenshot would help the reader find or recognize something, check the guide's references, alt text, and scene definitions under the checkout's [image rules](../../AGENTS.md#working-with-the-user). Report missing captures or visual checks for the user.

### Developer

Can a contributor carry out the documented workflow or reason about a change and know which guarantees to preserve? For a workflow, check commands, prerequisites, and signs of success. For design, explain boundaries, state ownership, invariants, and why a constraint matters. A detail that would change in a rewrite behind the same interfaces describes the implementation, not the architecture. For a reference, keep the precise fields, values, limits, and failure semantics a caller needs to honor the contract.

Explain what a developer would otherwise have to reconstruct. Avoid function-by-function narration, inventories of files, and incidental measurements.

### Agent

Would two agents following the instructions know when to start, what they may change, which decisions require the user, what to verify, and when to stop? Trace a normal case and a case that needs a decision. Check for conflicting rules, ambiguous handoffs, missing inputs, and output requirements that reward the wrong behavior. A skill links to project rules rather than restating them. Preserve the user's policy; report unresolved policy choices instead of deciding them.

## Edit for all audiences

3. **Purpose and structure.** Put the main answer early and the rest in the order the reader needs it. Look for sections organized around past incidents rather than reader questions. If the structure fails the reader, outline their questions and draft the answers from the scope and evidence without the old text open. Then compare the old document for needed facts the draft missed. Otherwise fix individual passages in place. Preserve incoming anchors or update the links.
4. **Ownership and scope.** Keep one authoritative home for each fact. A guide can explain a consequence while a developer reference specifies the underlying rule. For example, `docs/permissions.md` tells a user when to expect a prompt; `docs/dev/shell-rules.md` owns the exact rules. Link to the owner for detail rather than duplicating a specification or making the reader follow a link for an essential step. Resolve disagreements against the code. Move out-of-scope material to its named home when in scope for the audit; report needed changes outside the audit scope.
5. **Clarity.** State current behavior directly. Remove change history, correction narratives, and defenses of abandoned approaches. Keep limitations that affect a decision and reasons that explain a current constraint. Give direct instructions for tasks. Omit details that answer none of the reader's questions.
6. **Missing homes.** If a reader needs material no document covers, or one document joins unrelated jobs for different readers, propose a new document or split in the report. Leave existing passages in place and let the user decide. Do not create the document. The fact that the code states something does not make it discoverable to a reader.
7. **Accuracy.** Check claims that changed code puts in doubt (compare `git log` for the document and relevant code). Verify new and corrected claims against their source. For troubleshooting, distinguish a possible cause from a diagnosis: give the reader a way to tell whether the fix applies.

## Finish

8. Run `make format-docs` and check relative links and anchors with a script. Compare the diff with the starting state and scope. For each change, retrace the task using the edited text. If the reader still needs a fact you learned from the code, supply it or report the gap. Drop edits that only exchange one adequate phrasing for another.
9. Read this skill's `assets/_template.md` and write the report in `audits/docs/`, creating the directory if needed, named `YYYY-MM-DD-NNN-slug.md` with the next sequence for the day. Build the summary from the verified diff, one row per document you changed. Describe only what the text actually resolves.
10. Reply with the report's `Summary` verbatim (without the heading), then `**Report:**` and the report's absolute path. Stop.
