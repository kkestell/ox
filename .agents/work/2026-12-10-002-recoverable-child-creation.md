# Recover an interrupted child creation by name

## Plan

`.agents/plans/2026-12-10-002-recoverable-child-creation.md`

## Summary

A parent can recover a child by name after losing the creation response. Lookup waits for the parent's in-progress creation. Neither a lookup nor a same-name retry delivers another message.

## Decisions

- Omitting `name` lists children; explicitly supplying `""` gets the same invalid-name refusal as `create_session`.
- The interrupted-call test uses two real MCP attachments with an in-memory connection and `synctest` to force lookup during the blocked launch. Test clients in that bubble let it detect a deadlock instead of consulting the real test deadline.

## Checks run

- `make test-go` — lint and all race-enabled Go tests passed. The focused pause check covers recovery before and after restart.
- `go test -overlay <overlay> ./internal/server -run '^TestInterruptedCreateSessionLeavesChildToFind$'` — a temporary overlay that read children immediately instead of posting to the parent failed with `lookup during interrupted creation returned []`.
- `go test ./internal/server -run TestFixtures -update` — refreshed the harness catalog and MCP tool schemas.
- `make test-web` — lint, 245 unit tests, and 170 desktop/phone Playwright tests passed; 18 platform-specific cases skipped.
- `make format-docs` and `git diff --check` — clean.

## Manual verification

- `make screenshots ONLY=parity-tools-ox` — inspected the list icon, `ListChildren` label, and `survey` lookup summary at desktop and phone widths in both themes. Captures are in `.state/screenshots/parity-tools-ox/`.
- `scripts/screenshots.py serve parity-tools-ox` — run its printed relay command, then `xcrun simctl openurl Ox 'http://127.0.0.1:<port>/#Oi6bJ5eRn9h'` and `xcrun simctl io Ox screenshot /tmp/ox-recovery-simulator.png`. Inspected the same row in dark-mode Safari on the Ox simulator.
