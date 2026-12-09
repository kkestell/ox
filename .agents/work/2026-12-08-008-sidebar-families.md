# Session families in the sidebar

## Plan

`.agents/plans/2026-12-08-008-sidebar-families.md`

## Summary

Children list beneath their parent, oldest first, in every section, in families
closed until opened through a chevron button that does not select the row. A
closed family shows the path to each waiting descendant; Active keeps only rows
leading to a live descendant; Archived lists archived families with their
children. Open families live in the store and survive a reconnect. The plan's
goal is met.

## Departures from the plan

- A row below the top level sets its title in a new `--text-callout` token
  (`--text-sm` on desktop, `--text-lg` on the phone), a size smaller than a
  top-level title. The references show it, and the desktop child titles now
  match them to the pixel. The phone reference sits between `--text-lg` and
  `--text-xl`, equidistant; `--text-lg` keeps it in step with the subheading.
- The family chevron takes the title's color rather than the secondary label
  color, matching the references in both schemes.

## Decisions

- `waiting` recurses over all of a session's children, not only the ones the
  section lists. In Active a waiting child is always live, so the two agree.
- `live` and `waiting` stay unmemoized: grouping 1,000 sessions in 200 open
  families takes 0.04 ms in Workspaces and 0.06 ms in Active in Node 22 (V8),
  recorded in `docs/dev/architecture.md` as 0.1 ms.

## Checks run

- `make test-web` — 38 unit tests and 42 Playwright tests pass (10 skipped by
  layout), including the new "families" describe in both projects.
- `make compare ONLY="parity-sidebar-families parity-sidebar-open parity-sidebar-active"`
  — indents, chevron after each title, Show and Hide, and the waiting path to
  "Approve the federation directive" match the references at desktop and phone,
  light and dark. Remaining differences (row marks, bold titles, ellipsis) are
  task 3's.
- `make format-docs` — formatted `docs/dev/architecture.md`.

## Manual verification

1. Safari on the iPhone 17 simulator (iOS 26.2), `parity-sidebar-families`:
   tapping "Split the monorepo build"'s chevron opened its family and stayed on
   the sidebar; tapping the empty space at the end of "Update the README"'s row
   opened that session.

   ```sh
   scripts/screenshots.py serve parity-sidebar-families
   go build -o /tmp/ox ./cmd/ox && /tmp/ox <relay args it prints>
   xcrun simctl openurl "$UDID" "http://127.0.0.1:<port>/"
   axe tap -x 223 -y 184 --udid "$UDID" --tap-style physical
   axe tap -x 300 -y 360 --udid "$UDID" --tap-style physical
   ```
