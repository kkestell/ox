# TODO

## Harness capabilities

- [ ] Have each harness declare its capabilities through `harness/list` so the
  SwiftUI apps only offer supported actions. Today the global command list
  offers `/compact` on `agy`, which refuses it; Ox only emulates `/clear` by
  starting a new ACP session.

  Open design questions: what the declaration covers, whether to pass through
  commands advertised by ACP agents, and compatibility with older clients.

## Native file viewer and composer

- [ ] Render Markdown files with heading anchors, a source toggle, YAML front
  matter, and checkout-relative images.
- [ ] Add zoom for raster images.
- [ ] Make the model picker searchable.
- [ ] Add the `agy` icon.
- [ ] Hide the effort control when a model has no effort levels.
- [ ] Show context tokens used versus capacity, warn when nearly full, and show
  quota pace in text rather than color alone.
- [ ] Show the resolved directory when approving a child session outside the
  parent's directory.
- [ ] Show meaningful input details on generic approval cards.
- [ ] Persist unsent text and image attachments for existing sessions across app
  restarts, as new-session drafts already do.

## Build, test, and release

- [ ] Add Makefile targets for iOS builds and device installation. The Mac
  already builds and installs through `make install`.
- [ ] Keep the packaged OxKit JSONL fixtures in sync with
  `internal/server/testdata/fixtures` when `make update-fixtures` runs.
- [ ] Replace the UI test setup's dependency on the removed `ur` harness and
  old iPhone pairing configuration. Run against current `oxd` with the fake
  harness; use a TLS endpoint only for pairing tests.
- [ ] Run OxKit and XCUITest in macOS CI.
- [ ] Provide a way to drive taps and inspect accessibility in the iOS simulator.
- [ ] Decide how to sign and distribute the apps beyond local Mac installs and
  iPhone sideloading.

## Native policy and docs

- [ ] Define the native UI testing, simulator, and screenshot workflow in
  `AGENTS.md`, along with any design-token and SF Symbols conventions.
- [ ] Decide where to document native installation, iPhone pairing, and
  contributor workflows now that the former guides are gone.

## GitHub Archive

All open GitHub issues, captured so they survive outside GitHub:

- [#327](https://github.com/kkestell/ox/issues/327) — Give Auto's decision model the context it needs to catch interference and discarded work
- [#510](https://github.com/kkestell/ox/issues/510) — Name the sender of a message by agent name, not session title
- [#543](https://github.com/kkestell/ox/issues/543) — Reclaim idle worktrees, manage worktree storage, and use APFS copy-on-write
- [#552](https://github.com/kkestell/ox/issues/552) — Edit settings in the web client and apply them on save
- [#565](https://github.com/kkestell/ox/issues/565) — Add an interrupt_session tool for stopping a child session's turn
- [#622](https://github.com/kkestell/ox/issues/622) — Let a session message a top-level session it started
- [#632](https://github.com/kkestell/ox/issues/632) — Cut repeated handoffs, status updates, and CI runs from parallel reviews
- [#679](https://github.com/kkestell/ox/issues/679) — Apply Auto review to edits of Claude permission settings
- [#680](https://github.com/kkestell/ox/issues/680) — Keep Auto's decision instructions separate from mutable task content
- [#681](https://github.com/kkestell/ox/issues/681) — Apply Auto's sensitive-read policy to Pi's built-in reader
- [#688](https://github.com/kkestell/ox/issues/688) — Preserve already-written harness output when Ox quits
- [#696](https://github.com/kkestell/ox/issues/696) — Deleting an Ox session should not recreate its missing checkout folder
