# Review: web client UI changes (file tree footer, lost-connection dialog, usage bars)

Base: `bd15f76` (merge-base with origin/main). Reviewed: uncommitted working tree on `ox/Y7PWmiUnWFN`. No plan; the user directed the changes interactively. `docs/functional-requirements.md` is untouched by design and not reviewed.

Checks: the parent reports `make test` and `make e2e` passing on this tree (317 passed). Not rerun.

## Findings

### F1 (Low, Fix): the file tree's last rows sit under the home indicator outside a Git repository

`cmd/ox/web/src/style.css:~909`. The tree's `--bottom-inset` padding moved from the scrolling `.tree` to the new `footer`. The footer renders only when `tree.listing.changes()` exists, so a workspace outside Git has no footer and `.entries` ends with `var(--space-2)`. On an iPhone with a home indicator the last file rows are covered. Before the change the inset was always applied.

Fix: put the inset on `.tree` itself (`padding-bottom: var(--bottom-inset)`) and drop it from `footer`, so one rule covers both cases. Test: none; Playwright has no safe-area inset, so the phone check covers it.

### F2 (Nit, Fix): leftover whitespace and a rewrapped comment

- `style.css:~666`: a blank line added before the `Working…` comment, unrelated to the change.
- `FileTree.tsx` header comment: the rewrap leaves one short line ("scrolls. Each changed file and folder is colored by its"); reflow the paragraph.

## Rejected

- Touch-screen breakpoints (24.5rem/17.5rem) have no spec: Playwright runs with `pointer: fine`, and the values are design numbers the user approved in the browser. `AGENTS.md` leaves geometry to the user's judgment.
- `LostConnection` shows the modal from `onSettled`: the closed state is terminal until reload, so there is no re-open or unmount path to handle.

## Confirmed fine

- Specs obey `cmd/ox/web/AGENTS.md`: role/name locators, web-first assertions, no CSS assertions. The footer-in-view spec uses `toBeInViewport`, a permitted geometry exception. The Escape spec asserts visibility after the key.
- `listing`/`onOpenChanges` plumbing is removed everywhere it only fed the deleted button (`SessionView`, `App`, `TabArea`).
- `--used` and `--elapsed` are added to `style.test.mjs`'s inline allowlist; new values join `:root` tokens.
- `docs/architecture.md` does not state the changed facts.

**Verdict:** Fixes needed (F1, F2).

## Verification round 1

Revision: uncommitted working tree on `ox/Y7PWmiUnWFN`, after the fixes.

- F1: Resolved. `aside.files .tree` carries `padding-bottom: var(--bottom-inset)`, and the footer no longer adds it, so the inset applies with or without a footer.
- F2: Resolved. The stray blank line is gone and the `FileTree` comment is reflowed.
- New findings: none. The fixes touch only CSS padding and a comment. Checks were not rerun; no Go, spec, or behavior change since the passing run.

**Verdict:** Ready to commit.
