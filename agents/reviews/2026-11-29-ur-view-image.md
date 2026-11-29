# Review: Show images Ur reads in the transcript

## Scope and coverage

Reviewed the uncommitted changes on branch `ur-view-image` against base
`9f44a66` (`git merge-base origin/main HEAD`), with the plan
`agents/plans/2026-11-29-ur-view-image.md`. The working tree holds the plan,
the engine, wire, and adapter changes, `TestViewImage` and the updated Ur
tests, the `TestLiveUr` image step, and the edits to `AGENTS.md`,
`docs/architecture.md`, and `docs/functional-requirements.md`.

Checked against the plan's Goal, Decisions, Requirement changes, and the
user's answers to both product questions (no approval for `view_image`; the
requirement **Ur's image viewing** with the plan's text). Read the open `bug`
issues; none covers this code.

The change touches harness driving, but only inside Ur's engine and its
adapter, with no new state owner in `oxd`, timer, or asynchronous edge:
`view_image` is answered synchronously on the loop goroutine. It was reviewed
in this session without concern reviewers.

Gaps:

- `make test` and `make live` were taken from the implementing session's
  report and not rerun here; `go test -race ./internal/ur/...` was.

## Summary

| ID | Severity | Category | Action | Status | Title                                                  |
| -- | -------- | -------- | ------ | ------ | ------------------------------------------------------ |
| F1 | Low      | Testing  | Fix    | Open   | No test guards the adapter's refusal of non-image data |

## F1. No test guards the adapter's refusal of non-image data

Low · Testing · Fix · `internal/ur/agent.go:236`

The plan makes the adapter's `update` the boundary for a `tool_result`'s
images: it breaks the protocol on images with any other update type, or on
bytes that are not PNG, JPEG, GIF, or WebP. `TestUnexpectedExit` covers the
first refusal. The second, `agent.NewImage` failing, has no test, so removing
it passes the suite and arbitrary bytes would be stored and served as an
image.

### Evidence

Replacing `if !ok` with `if false && !ok` in `update` and running
`go test ./internal/ur/ -run 'TestUnexpectedExit|TestViewImage'` passes.

### Action

Keep the guard and add a case to `TestUnexpectedExit`'s table, beside "images
on another update": the stand-in writes an `update` event of type
`tool_result` whose `images` hold data that is not an image (for example
base64 of `hello`), and the agent ends with
`Ur broke its protocol: a tool_result image that is not a PNG, JPEG, GIF, or WebP image`.

## Checks run

- `go test -race ./internal/ur/...`, `go vet ./internal/ur/...`, `gofmt -l internal/`: pass, clean.
- Requirements diff compared word for word with the plan's Requirement
  changes: identical, placed after **Ur's shell commands**.
- Spot-checked removals, each reverted:
  - final `flush()` in `conversation.messages`: `TestViewImage` fails.
  - `flush()` before a non-tool message: `TestViewImage` fails.
  - the regular-file check in `readImage`: `TestViewImage` fails.
  - the adapter's non-image refusal: no test fails (F1).
  - the post-read size check in `readImage`: no test fails. It guards a file
    that grows between `os.Stat` and the read, which normal use does not
    reach, so no test is asked for.
- The web client's `toolSubject` shows `view_image`'s `path` as the call's
  summary, as the plan says, with no client change.

## Verification 1

Checked the working tree after the F1 fix: the only change since the review is
a new case in `TestUnexpectedExit` in `internal/ur/ur_test.go`. Ran
`go test -race ./internal/ur/...` (pass) and `gofmt -l internal/ur` (clean),
and took `make test` passing from the implementing session's report.

| ID | Status   | Evidence                                                                                                                                  |
| -- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| F1 | Resolved | `TestUnexpectedExit/tool_result_image_that_is_not_an_image` passes, and fails with the adapter's `NewImage` refusal disabled, then restored |

No new findings.

## Verdict

Ready to commit. F1 is resolved.
