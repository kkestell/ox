# Open images in file tabs

## Scope and coverage

Reviewed the uncommitted changes on branch `image-file-tabs` against base
`15456b0` (`git merge-base origin/main HEAD`), checked against
`agents/plans/2026-11-28-image-file-tabs.md`. The working tree held the 17
modified files from the implementing session and the untracked plan; this
review added only this file.

The change adds one oxd method (`workspace/read_image`), one result variant of
`workspace/read_file`, one relay route, and a page-side tab kind. It adds no
state in oxd, no persistence, and no harness driving, so the review ran in this
session without concern reviewers.

Gaps:

- How the image tab and the clickable thumbnails look was not judged; the user
  judges the views listed in the final response.

## Summary

| ID | Severity | Category     | Action   | Status | Title                                                       |
| -- | -------- | ------------ | -------- | ------ | ----------------------------------------------------------- |
| F1 | Low      | Testing      | Fix      | Resolved | No test tells two transcript images' tabs apart           |
| F2 | Low      | Construction | Rejected | —      | An image tab's session is taken from the layout's root      |
| F3 | Low      | Simplicity   | Rejected | —      | Each poll of an image file reads up to 1 MiB to sniff its type |

## F1. No test tells two transcript images' tabs apart

Low · Testing · Fix · `cmd/ox/web/src/tabs.ts:34`

`tabKey` keys an image tab `image:<id>`, so each transcript image gets its own
tab and clicking one again shows its tab. Both e2e tests click a single image,
so a key shared by every image tab passes them: clicking a second, different
image would then show the first image's tab instead of opening its own, and no
test would notice.

### Evidence

Replaced `` return `image:${tab.id}`; `` with `return "image";` in `tabKey`.
The e2e run rebuilds the bundle (`e2e/global-setup.ts`). Both "clicking an
image …" e2e tests passed, and `tabs.test.mjs` passed 16 of 16. Restored the
file afterwards.

### Action

Add a case to `cmd/ox/web/tabs.test.mjs`, the cheapest layer that observes
`openTab`: opening two image tabs with different IDs leaves two tabs, the
second active; opening the first again adds none and makes it active.

## F2. An image tab's session is taken from the layout's root

Low · Construction · Rejected · `cmd/ox/web/src/TabArea.tsx:153`

`Tab` lets an image tab sit in any layout, and `GroupView` renders it only when
the area's root is a session, showing an empty pane otherwise. Rejected: the
plan decided this narrowing, and the state is unreachable, since an image tab
opens only through `ox.control(sessionId)` from a session's transcript and a
session's layout never passes to a draft. Carrying the session ID in the tab
would duplicate a fact the layout's owner already fixes.

## F3. Each poll of an image file reads up to 1 MiB to sniff its type

Low · Simplicity · Rejected · `internal/server/files.go:133`

`readFile` reads the first `maxFileSize+1` bytes of an image file every second
while its tab shows, though `ImageType` looks at 512. Rejected: an unmeasured
scaling cost on a page-cache read, and keeping one read path for text and
images is simpler than a two-step read.

## Checks run

- `make test`: lint, `go test -race ./...`, and the Node suites passed.
- `npm --prefix cmd/ox/web run e2e -- -g image`: 17 passed, including the
  three new tests.
- Spot-check: `tabKey`'s image case collapsed to a shared key; every test
  passed (F1).
- Spot-check: `readFile`'s 10 MiB guard disabled; `TestWorkspaceFiles` failed
  on `big.png`. Restored.
- `make live` was not run: the change does not alter how Ox drives Claude Code.
- Not checked against `/ox-work`'s Tests proved list, which the request did not
  pass on; the spot-checks above stand in for it.

## Verification 1

Checked the working tree on base `15456b0`, where the only change since the
review is the new test in `cmd/ox/web/tabs.test.mjs`; every other file's diff
is as reviewed. Ran `make test` (lint, Go with `-race`, Node suites: 56
passed) and the F1 test with and without the fix.

| ID | Status   | Evidence                                                                                                                                       |
| -- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| F1 | Resolved | "each image opens its own tab; opening one again only shows it" passes, and fails with `tabKey`'s image case collapsed to a shared key (16 of 17) |

No new findings.

## Verdict

`Ready to commit`: F1 resolved; F2 and F3 rejected.
