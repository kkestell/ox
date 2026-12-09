# Local drafts and image attachments

## Plan

`.agents/plans/2026-12-09-005-drafts-attachments.md`

## Summary

New-session editors remain local until their first send. Both kinds of editor preserve ordered image attachments, text and request ownership across navigation. The stand-in accepts image prompts and publishes a created session only after its reply.

## Decisions

- A browser that cannot store an image keeps it sendable in memory and publishes no unwritten image key. Available text is still saved.
- Each asynchronous file read has a ticket. Archiving invalidates outstanding tickets even if the session is reopened before the read finishes.
- The grouped draft model picker and joint staging of overlapping files belong to milestone integration.

## Checks run

- `cd cmd/ox/web && npx vitest run src/{attachment,composer,route,sidebar,store,calls}.test.ts` — 53 passed.
- `cd cmd/ox/web && npx vitest run src/promptStorage.test.ts` — 3 passed, including offline image storage, FIFO attachment batches and an archive during a read.
- `cd cmd/ox/web && npx tsc --noEmit` — passed. Scoped Biome formatting and checks passed for task-owned files.
- `python3 -m py_compile scripts/screenshots.py` and a direct fixture check of create, snapshot, image content/type and reset — passed. No live harness was used.

## Manual verification

- Desktop and phone reference images inspected during implementation. `make test-web` integrated run passed (209 Vitest tests, 131 Playwright tests, 11 platform-specific skips); `.state/integration/test-web-3.log`. Reused the successful interactions in `tests/drafts.spec.ts`, `tests/composer.spec.ts`, and `tests/sidebar.spec.ts` rather than rerunning the suite.
- Inspected desktop Chromium 1440×900 and phone WebKit 402×778 interaction screenshots copied from `cmd/ox/web/test-results` to `.state/integration/{desktop,phone}/`: `work-locally.png`, `ready-image-only.png`, `working-attachments.png`. Draft rows/pickers, attachment strip, validation message and Send remain visible. See the platform montages and desktop detail crops in `.state/integration/`.
- Built the relay (`go build -o .state/integration/ox ./cmd/ox`), served the synthetic scene (`scripts/screenshots.py serve .state/integration/ios/scene.json`), ran the relay on its socket, then opened it with `xcrun simctl openurl` in the booted iOS Simulator (402×874 points, dark appearance). Used `axe tap --tap-style physical` and `axe type` to open New Session, move from atlas to field-guide and select Work Locally (`draft.png`, `workspace.png`, `workspace-moved.png`, `worktree-menu.png`, `work-locally.png`). Generated a synthetic blue/yellow PNG with ImageMagick and imported it into the Simulator via `xcrun simctl addmedia`; opened Attach Images, selected only that image in the native Photos picker, saw the matching thumbnail and enabled image-only Send (`draft-attached.png`), then removed it and saw Send disabled (`draft-removed.png`). Typed a draft prompt with the software keyboard open (`draft-keyboard.png`); workspace and worktree rows, editor and primary action remained reachable. The exact commands and captures are in `.state/integration/ios/actions.log` and its directory. No confirmed product defect. The integration fixture and relay were stopped afterwards.

Closing reference comparison for `new-session parity-new-session parity-attachments` in both schemes is deferred to the milestone's grouped draft picker integration. Unit/type-check logs are in `.state/drafts/`.
