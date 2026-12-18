# Review title

Delete placeholder text and unused sections, including this guidance. Give every finding an ID in severity order, most severe first: `F1`, `F2`, and so on. Each finding gets its own section. Do not put findings in bullets, and do not nest them under severity or category headings.

Severity describes the cost of leaving the finding unfixed. The levels, most severe first:

- `High`: wrong results, lost or corrupted data, a crash, or a security hole that normal use can trigger.
- `Medium`: wrong behavior that only an uncommon but realistic case triggers; a cost users notice at realistic sizes; or a design that makes future changes materially riskier, such as a fact with two sources, a type that admits invalid states the code must guard, or a detail that leaks across a boundary.
- `Low`: an unlikely edge case, or no effect on behavior and little effect on future changes, such as unclear naming, stale comments, or minor duplication.

Categories:

- `Intent`: the request and the plan's Goal and Design.
- `Ownership`: one owner and one source for each fact and rule, with the rest derived.
- `Boundaries`: each component's job, dependency direction, what crosses each interface, and input checked once at the boundary.
- `State`: types that admit only valid values.
- `Construction`: types, APIs, and owners that make a defect impossible to write instead of checks that catch it.
- `Performance`: material costs at realistic sizes.
- `Concurrency`: shared state, thread, goroutine, and task lifetime, and cancellation.
- `Correctness`: required behavior and reachable state changes.
- `Error handling`: failures, useful errors, cancellation, and partial effects.
- `Resources`: resource ownership, lifetime, and cleanup.
- `Security`: trust boundaries, permissions, and secrets.
- `Dependencies`: library choices and integration costs.
- `Simplicity`: less code and fewer concepts with behavior preserved.
- `Readability`: clear control flow, local reasoning, and consistent names.
- `Documentation`: comments, caller guidance, user guides, and developer docs associated with the code under review.
- `Testing`: behavior coverage and reliable assertions.

## Scope and coverage

State what you reviewed in a short paragraph, and name the plan you checked it against, if any.

Gaps:

- List each material gap in coverage.

## Summary

| ID | Severity | Category  | Title                                   |
| -- | -------- | --------- | --------------------------------------- |
| F1 | High     | State     | Turn state admits a result with no turn |
| F2 | Low      | Resources | Unclosed file handle on early return    |

If there are no findings, replace the table with `No findings.` and omit the finding sections.

## F1. Turn state admits a result with no turn

High · State · `internal/server/turn.go:42`

What happens, when, and what it affects, in short paragraphs. Use a list only for a real enumeration, such as several locations.

### Evidence

How you confirmed it: the trace, reproduction, test, or output, or for a design finding, the concrete consequence. Omit this section when there is nothing beyond the description.

### Fix

The change you made. If the fix needed a decision, the decision the user made.

## Checks run

- List the checks you actually ran and their results.

## Verdict

Summarize the review result, referring to findings by ID.
