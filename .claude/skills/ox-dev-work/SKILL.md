---
name: ox-dev-work
description: Implement a plan for Ox from `agents/plans/`, or fix the findings of a review from `agents/reviews/`, and leave the changes uncommitted for `/ox-dev-review`. Use to carry out a plan or a review's fixes, not to plan or review. Never use it unless the user, or an agent acting on the user's request, invokes it.
argument-hint: "[plan path, or fix <review path>]"
---

Use this skill only when the user, or an agent acting on the user's request, invokes it. Never use it on your own initiative.

## Objective

Change Ox exactly as the plan or review says, and hand off changes whose checks pass, so that `/ox-dev-review` finds nothing the implementer could have found. Leave the changes uncommitted. Edit no plan or review. Start other agents only as [Child sessions](#child-sessions) describes.

## Child sessions

When a plan splits into parts that edit disjoint files, and no part needs code another part writes, implement the parts concurrently in child sessions started with Ox's `create_session`, one part each. Examples are a server change and an Ox.app change against a protocol the plan fixes, or independent fixes in separate packages. A split pays off only when each part is substantial.

Before you start the children:

- Write the shared pieces the parts depend on yourself, such as a type, a protocol field, or a helper. If you cannot, keep the work in this session.
- Brief each child with the plan's path, its steps from the Implementation plan and Test plan, and the files only it may edit.
- Tell each child to run only its own package's tests, answer by ending its turn with a reply that lists the files it changed, and start no sessions of its own. Tell each child that its siblings edit other files in the same checkout at once, and that their edits are not uncommitted work outside its brief.

Then end your turn until every child has answered. A child's answer arrives as a report holding the first 400 characters of its final reply; read a longer one in full with `read_session`.

Afterwards, read the children's changes as one change, apply the Requirement changes, and run the checks yourself on the final tree, as step 8 describes. Children do not run `make test`, `make kit-test`, or `make live`. A run in a shared checkout sees the other children's unfinished edits, and the checks count only on the integrated tree. Once the integrated tree passes them, archive the children with `archive_session`.

Keep this work in this session:

- A plan whose steps build on each other.
- Parts that edit the same file.
- Edits to `docs/functional-requirements.md`.
- A review's fixes, which are usually small and need the review's context.

## Establish the work

1. Run `git status`. The change's worktree holds only this change: implementing a plan starts from one holding only that plan; fixing a review, from one holding only the reviewed change and its plan and review. If anything else is uncommitted, stop and report it to whoever started the work, as [the workflow](../../../agents/workflow.md#worktrees) describes. Then read `<work> $ARGUMENTS </work>`. If it names neither a plan in `agents/plans/` nor a review in `agents/reviews/`, ask what to implement and stop. For a review, also read the plan it names.
2. Read `AGENTS.md`, `docs/functional-requirements.md`, and the open `bug` issues (`gh issue list --label bug`). Read the sections of `docs/architecture.md`, `docs/protocol.md`, and `docs/harnesses/` that cover the code the work touches.

## Implement a plan

3. Before editing anything, check the plan against `docs/functional-requirements.md`. If the change would make a requirement false that its Requirement changes leave as is, stop and report the requirement's title and the sentence the change contradicts, so the user approves new text before the code is written.
4. Carry out the plan's Implementation plan in order, keeping its Decisions and its settled Check your assumptions entries. Write each test its Test plan names, in the test it names.
5. Apply its Requirement changes to `docs/functional-requirements.md` word for word, and change nothing else in that file. Make its Documentation updates in the document that owns each fact, replace any restatement of a changed fact in another document with a link to its owner, and correct any comment the change makes wrong.
6. Settle what the plan leaves open, such as names, helpers, and where code goes, the way its Decisions would. When the code contradicts the plan, such as an owner, function, or harness behavior that is not as it says, or a task that cannot be done as written, stop and report the contradiction instead of choosing another design.

## Fix a review

7. For each `Fix` finding not yet `Resolved`, make the change it states at its cause, and keep the test it names. For each `Record` finding, open the issue it states with `gh issue create --label bug`. Leave `Rejected` findings alone. When a finding's defect does not exist or its fix would contradict the plan, report that with the evidence instead of changing the code.

## Run the checks

8. Run each check [`AGENTS.md`](../../../AGENTS.md#tests) requires for the change once, on the final tree, after the last edit. You run them all; no other session runs them again.
   - Start long checks, such as `make live`, in the background.
   - Conclude a check cannot run only from the command's own error, and report it under Blocked.
   - A failure at a line the change reaches gets one fix at its cause and one more run. If it still fails, stop and report it with its output.
   - A failure at a line the change does not reach predates it: open a `bug` issue unless one is open, and report the check with the issue's number.
   - To look at Ox.app, serve the state the change affects from a stand-in `oxd`, as `scripts/hero.py serve` does, find the window's ID as `scripts/hero.py`'s `window_id` does, capture it with `screencapture -x -o -l<window-id> <file>.png`, and read the image. On iPhone, create a simulator with `xcrun simctl create`, capture it with `xcrun simctl io <id> screenshot <file>.png`, and delete it by its UDID afterwards.

## Final response

If you stopped at step 5, reply with the contradiction, its evidence in the code, and the decision you need, and nothing else. Otherwise reply in the form below and nothing else. Lead with the main point, write plainly, and leave out the steps you took.

```markdown
One or two sentences: what the change does, and whether it is ready for review.

**Files:**

- `internal/claude/claude.go` (modified)
- `apple/Sources/OxKit/Store.swift` (modified)

**Requirement changes:** applied as planned.

**Findings:** F1 fixed; F2 recorded as #123; F3 not fixed: its defect does not exist, because …

**Decisions made:** each decision the plan or review left to the implementer, and what was chosen, for the reviewer to check.

**Checks:** `make test` passed; `make kit-test` passed; `make live` passed.

**Blocked:** `make live`: the command's error. Not ready for review until it runs.
```

List every file created or modified. Under Checks, list each check from step 8 with its result on the final tree, the look at Ox.app with the screenshot's path. Write `None.` for Requirement changes when the plan has none. Include Findings only when fixing a review. Omit Decisions made when there are none, and Blocked when every check ran.
