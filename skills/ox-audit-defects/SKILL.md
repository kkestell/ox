---
name: ox-audit-defects
description: Audit Ox for structures that let classes of defects happen, such as a state the types allow but the design forbids, one fact kept in two places, or a rule several callers decide for themselves. Draws on past plans, reviews, fixes, and known issues as evidence, confirms each structure in the code, and writes the audit in Ox's records directory, marking each finding to plan or rejected with its reason. Fixes nothing. Never use it unless the user invokes it or explicitly asks for it.
argument-hint: "[scope: whole repository, an area, or since a revision or earlier audit]"
---

Use this skill only when the user invokes it or explicitly asks for it. Never use it on your own initiative.

## Objective

Find the structures in Ox that let defects happen, and write an audit that tells the user which are worth changing. A structure is worth changing when keeping it costs more than replacing it: the defects it has caused, the defects it still permits, and the checks, guards, and syncing it forces on every reader. Give every finding one action:

- `Plan`: a confirmed structure whose replacement costs less than keeping it.
- `Rejected`: speculative, a misreading of the intended design, or cheaper to keep than to replace. The reason is recorded so the next audit does not raise it again.

The audit recommends which finding to take up first. The user chooses which findings to act on.

Change no code, tests, or documentation. Write only the audit file. Do not start other agents.

Briefs, plans, work logs, reviews, retros, and audits live in Ox's records directory, `${XDG_STATE_HOME:-$HOME/.local/state}/ox/agents/`, which every checkout shares. Paths such as `audits/defects/` below are relative to it.

## Gather the evidence

1. Read `<audit_scope> $ARGUMENTS </audit_scope>`. With no scope, audit the whole repository since the last audit in `audits/defects/`, or all history if there is none. Record the revision and the state of the working tree you audit.
2. Read `AGENTS.md`, `docs/dev/architecture.md`, and, for client code, `docs/dev/web-client.md`. Read the relevant sections of `docs/dev/protocol.md`, `docs/dev/mcp-tools.md`, and `docs/dev/harnesses/` for the interfaces in scope.
3. Read the earlier audits in `audits/defects/` and the `bug` issues, open and closed (`gh issue list --label bug --state all --limit N`), and note which earlier findings have landed and which are still open. Do not raise a finding an earlier audit or review rejected unless the evidence its reason rests on has changed.
4. Collect the defects in scope, starting with the findings in `reviews/` and `retros/`, the `bug` issues, and the merged pull requests in scope (`gh pr list --state merged --limit N`). For both lists, choose a numeric `N` large enough to cover the scope. If the list reaches that limit, increase it until you have the full set or record the coverage gap. Then read the messages of the commits in scope, and read the diff of a commit that fixes behavior only when no review explains it. For each defect, note what went wrong, where, and what the fix changed: the structure that allowed it, or a guard, special case, or retry at the symptom.

## Find the structures

5. Group the defects by the cause they share, across features, files, and components. Two defects with one cause, a fix that guarded a symptom, and a fix that had to touch several places to keep them in agreement each point at a structure. For each group, ask why the code could reach the wrong state at all.
6. Read the code in scope for structures no defect has exposed yet. Ask of each piece of state what keeps it consistent with everything that depends on it, and of each rule who decides it. The structures `AGENTS.md` ("Code") names are the common ones; also look for logic written twice that must agree, state copied across a boundary and kept in sync, one concept with several names or representations, an abstraction its callers work around, special cases gathering at one place, checks for states the design says cannot exist, and options, retries, fallbacks, and recovery that no current requirement needs. Code that looks alike but need not agree is not a finding.
7. For each candidate, establish:
   - The structure, and every place it appears in the code.
   - The wrong states it lets the code build, which of them have happened, with the defects that showed them, and which are reachable now.
   - The structure that would make those states impossible to build. Treat the documented design as earlier choices, open to question: for each piece of state involved, list every component the docs or code say owns, holds, tracks, or decides it, find which component observes the events that change it, and ask which single owner or representation would leave no wrong state to build. Name that owner even when the docs name another.
   - What the replacement removes: the guards, syncing, and special cases that exist only because of the structure.
8. Confirm each candidate by tracing the code, reproducing a wrong state, or running a focused check: a unit test, a probe against a [disposable scene](../../docs/dev/documentation.md#serving-a-scene), or a small live check against a real harness as [the live tests](../../CONTRIBUTING.md#validate-a-change) run them. Keep any probe files in a temporary directory and remove it when done. A candidate that has caused no defect and permits no wrong state normal use reaches is `Rejected` as speculative. A structure whose past defects were each guarded at the symptom is not speculative, even when normal use reaches no wrong state today: the guards, and the next path that must repeat them, are its cost.
9. Give each confirmed structure its action, weighing the cost of keeping it against the cost of replacing it: the code and tests the change touches, the risk to behavior users rely on, and whether it changes anything the user can observe. When a plan in `plans/` chose the structure on purpose, quote the plan's reason and weigh it; the replacement has to answer it. Prefer the replacement that deletes the most code. Whether a replacement would change what the user sees is for `/ox-plan` to settle with the user; note it, and do not ask.

## Write the audit

10. Read this skill's `assets/_template.md` and write the audit in `audits/defects/`, creating the directory if it does not exist, named `YYYY-MM-DD-NNN-slug.md` with the next sequence for the day.
11. Make each `Plan` finding complete enough to plan from: the structure, every place it appears, the defects it caused, the wrong states it still permits, the owner or representation that replaces it, and what the replacement removes. Leave the design of the change to the plan. Record a candidate as a `Rejected` finding only when a later audit or review would otherwise raise it again: an earlier review raised it, or it has the shape of a structure this audit looks for. State the reason.
12. Give the final response and stop.

## Final response

Reply in the form below and nothing else. Lead with the main point, write plainly, and leave out the candidates you ruled out without recording them and the steps you took.

```markdown
One or two sentences: what the audit found, and the number of findings by action.

| ID | Cost | Action   | Title                                     | Places |
| -- | ---- | -------- | ----------------------------------------- | ------ |
| F1 | High | Plan     | Session state copied into each connection | 4      |
| F2 | Low  | Rejected | Two similar argument parsers              | 2      |

**Audit:** `~/.local/state/ox/agents/audits/defects/YYYY-MM-DD-NNN-slug.md`

**Recommended finding:** F1, Session state copied into each connection.
```

List every finding, `Plan` findings first, each group by cost, highest first. If there are no findings, replace the table with `No findings.` Give the audit's absolute path. Places is the number of places the structure appears. Recommend the highest-cost `Plan` finding by ID and title when there is one.
