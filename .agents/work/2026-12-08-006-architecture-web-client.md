# Architecture: the web client in place of the SwiftUI client

## Plan

`.agents/plans/2026-12-08-006-architecture-web-client.md`

## Summary

`docs/dev/architecture.md` now describes four programs and the web client; the
SwiftUI client section, Ox.app's diagram nodes, and `cmd/pairfront` are gone,
and `cmd/ox` joins the package diagram and table. The web client notes are one
section with a module table, cross-component rules, and a state owner table.
The plan's goal is met.

## Departures from the plan

- The module table adds `protocol.ts`, which the plan's Related code list
  omitted; it is a module in `cmd/ox/web/src`.
- "The phone's level is the route's depth and has no state of its own" lives
  in the Layout paragraph instead of after the state owner table, so it is
  stated once.
- `DesktopLayout`'s state is described as reset each time it mounts (both in
  the owner table and in Layout), not "on each load": switching layouts
  unmounts it too.

## Decisions

- Navigation's "Selecting a session replaces the entry" stays, as the plan
  keeps each note's facts; no code selects a session yet, since the sidebar's
  rows come in a later milestone.

## Checks run

- `make format-docs` — leaves `docs/` formatted.
- `grep -nE 'SwiftUI|Ox\.app|OxKit|pairfront|iPhone app' docs/dev/architecture.md`
  — no matches.
- Anchor check: every `](#…)` link in `architecture.md` and every
  `architecture.md#…` link in `docs/`, `README.md`, and `AGENTS.md` names an
  existing heading — none broken.

## Manual verification

1. `cmd/ox`'s imports match its diagram edges.

   ```sh
   sed -n 3,25p cmd/ox/main.go | grep internal
   ```

   `internal/config`, `internal/jsonrpc`, `internal/paths`.

2. `oxd -fake` exists for the Fake agent's sentence.

   ```sh
   grep -n '"fake"' cmd/oxd/main.go
   ```

   The `-fake` flag adds the fake harness.

## Follow-up work

- `cmd/oxd/main.go`'s `-menu-bar` flag help still says "Ox.app passes it";
  `docs/configuration.md` and `docs/storage.md` still name Ox.app.
