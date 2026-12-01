# Pin approval buttons in Ox.app and drop the transcript's trailing spinner

## Scope and coverage

Uncommitted changes on `ox-app-pinned-buttons` against base `cd4d3df` (HEAD,
`git merge-base origin/main HEAD`), checked against
`agents/plans/2026-12-01-ox-app-pinned-buttons.md`. Working tree:
`docs/functional-requirements.md`, `macos/Sources/Ox/ApprovalsView.swift`,
`macos/Sources/Ox/ComposerView.swift`, `macos/Sources/Ox/TranscriptView.swift`,
and `macos/Sources/OxKit/Transcript.swift` modified; the plan untracked.

The change is presentation only in Ox.app, so the categories reached are
Intent, Requirements, Construction, Testing, and Documentation. No concern
reviewers were started.

The requirements diff matches the plan's Requirement changes word for word, for
"Working" and "Permission requests". `PendingView` shows `store.front(session)`,
the approval the Allow and Deny menu commands answer, keyed by `approval.id`;
drafts stay in `Store` keyed by approval ID, so an approval waiting behind
another keeps its draft and page ("Unsent text", "Questions from Claude"). Only
one Allow or Next button now carries `.defaultAction`. `lastItem` has no
reader outside `Transcript`.

Layout was checked by hand against the running `make dev` in this worktree,
with Haiku sessions and Ox.app's `--snapshot`:

- An AskUserQuestion with four options, each with a 25-line preview: the
  options scroll inside the card, and Decline and Submit stay visible below
  them.
- A Bash permission request with a 40-line heredoc, collapsed and expanded
  (expanded by a temporary edit, reverted): the reply field, Deny, and Allow
  stay visible below the scrolling input.
- A running turn shows no trailing spinner; the running tool row still spins.

Issues: the new "Working" text, "While the agent works, its session shows that
it is working, until the turn ends", is met throughout a turn by the sidebar
state and the Stop button in both clients. That resolves #257 ("Working… does
not show while a tool call's input streams"), which the pull request should
close.

Gaps:

- Two approvals waiting at once were not reproduced live (Claude ran the
  second, read-only call without asking). The card renders only
  `store.front`, and `frontIsTheFirstWaitingApproval` covers the order.
- Scrolling and paging were not exercised interactively, as `--snapshot`
  cannot click: the scroll offset when Next moves to a taller or shorter page
  of a multi-question form is unchecked.

## Summary

| ID | Severity | Category      | Action | Status | Title                                           |
| -- | -------- | ------------- | ------ | ------ | ----------------------------------------------- |
| F1 | Low      | Documentation | Fix    | Resolved | `PendingView` comment says the web client shows one approval |

## F1. `PendingView` comment says the web client shows one approval

Low · Documentation · Fix · `macos/Sources/Ox/ApprovalsView.swift:4`

The comment reads "PendingView is the session's oldest waiting approval, on a
card tucked beneath the composer's box, as the web client shows it." The web
client stacks every waiting approval, so "as the web client shows it" now
describes the opposite of what the web client does, and goes stale once the web
client is retired.

### Evidence

`cmd/ox/web` renders every pending approval; the plan's first Check your
assumptions entry states the web client still stacks them.

### Action

Drop "as the web client shows it" from the comment. No test.

## Checks run

- `macos/build.sh`: builds.
- `swift build --product Ox` after touching the changed files: no new warnings.
- `macos/test.sh`: 145 tests in 10 suites pass, including
  `frontIsTheFirstWaitingApproval`.
- By-hand layout check through `make dev` and `--snapshot`, as above.
- `make test`, `make e2e`, and `make live` skipped: the change touches no Go,
  web client, or harness code.

## Verification 1

Working tree on base `cd4d3df`, with the F1 fix uncommitted. Only the
`PendingView` comment changed since the review; the diff is otherwise as
reviewed. Checks: `macos/build.sh` builds, and `macos/test.sh` passes 145
tests in 10 suites.

| ID | Status   | Evidence                                                                      |
| -- | -------- | ----------------------------------------------------------------------------- |
| F1 | Resolved | `ApprovalsView.swift:4` no longer mentions the web client; comment-only change |

No new findings.

## Verdict

`Ready to commit`. The pull request should carry `Fixes #257`.
