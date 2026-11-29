# Show new-session drafts in the sidebar and keep them across reloads

## Goal

A new-session draft is invisible once the user leaves it: the sidebar lists only sessions, so a half-typed prompt looks lost, and a reload really does lose it. The sidebar should list each workspace's draft above its sessions, with a dashed-circle icon and the typed prompt as its title ("Untitled" while empty). A draft with no text disappears from the sidebar when the user navigates away. A draft's text and settings survive a reload. Right-clicking a draft offers Discard draft.

Web client only: no protocol, `oxd`, or persistence-on-the-server change.

## Related code

- `cmd/ox/web/src/App.tsx` — `Layout` owns `drafts`, `selected`, `select`, `finish`, and the effect that drops drafts of unlisted workspaces. It will also own persistence and discard.
- `cmd/ox/web/src/NewSessionView.tsx` — `createDraft` builds a draft (control, `choice`, `worktree`). It gains an optional saved value to start from.
- `cmd/ox/web/src/sessionControl.ts` — the draft's composer text (`text`, `setText`, `sendable`, `images`, `creating`).
- `cmd/ox/web/src/Sidebar.tsx` — `SessionRow`, `Menu`, `MenuRequest`, per-workspace `<ul>`, the "+" button.
- `cmd/ox/web/src/style.css` — `nav li` rules, icon classes (`.archive`, `.plus`, from `lucide-static`), `.status`.
- `cmd/ox/web/src/ox.tsx` — `ready`, `listsWorkspace`, `release`, `defaults`, `harnesses`.
- `cmd/ox/web/e2e/workspace.spec.ts`, `e2e/ui.ts` — draft specs (`newDraft`, `openMenu`, `menuItem`, "removing a workspace discards its draft", reload at ~line 869).
- `docs/functional-requirements.md` — "Unsent text", "Menus".

## Decisions

- **Requirements:** "Unsent text" changes (below); "Menus" gains the draft; a new requirement "Drafts in the sidebar". "Creation keeps the user's view", "Failed creation" (Reopen draft) are unchanged and still hold: a draft stays in `drafts` until its session exists or its workspace goes.
- **Construction — one source per fact.** The draft's text lives only in its control, its settings only in the draft's `chosen`/`worktree` signals. localStorage is a mirror written from them, never read after startup. Whether a draft shows in the sidebar is derived, not stored: `selected is this draft || control.sendable()` (text or attached images; an image-only draft stays listed in memory but is not persisted, so it is gone after reload). Its title is derived: `control.text().trim()`, else "Untitled" (CSS `nowrap` collapses newlines and truncates).
- **Draft row.** A hidden draft (unselected, nothing typed) stays in `drafts` with its tabs and settings, as drafts do today; only the row is absent. The row is the first `<li>` in the workspace's `<ul>`, before pinned sessions. It is a `button.open` with `aria-current` when selected, a `.icon.circle-dashed` (lucide `circle-dashed`, `role="img"`, label "draft") in the status slot, and the title in `--muted-foreground`-class color (dimmer than sessions in either color scheme; use existing tokens, add none unless needed). It has no chevron and no pin. The "+" button is unchanged: it selects the workspace's one draft, creating it if absent.
- **Menu.** `MenuRequest.target` gains `kind: "draft"` with `id` = the workspace ID. Items: only "Discard draft", disabled with "Wait until Ox answers" while `control.creating()`. The draft row has a `MenuButton` labeled "Draft actions" and the right-click handler like `SessionRow`. `openMenu` returns none once the draft is gone, as it does for a deleted session.
- **Discard.** `App` provides `discard(draft)`: removes it from `drafts` and calls `ox.release(draft.id)`. If it was selected, selection becomes `undefined` (the blank page) and the hash is cleared, the same state as a fresh page with no session in the URL. No confirmation dialog: the user asked for a plain menu item, and the draft is text the user typed moments ago.
- **Persistence.** Key `ox.drafts`: JSON array of `{ workspace_id, text, choice?, worktree }`; `choice` is the `{harness, model, effort, permission_mode}` the user changed (absent while following defaults), `worktree` the Location choice. Names follow the protocol. Written by one effect in `Layout` over `drafts()` and each draft's text, choice, and worktree, persisting only drafts whose `text.trim()` is non-empty (an empty draft has no row, so there is nothing to bring back). Draft IDs are not stored; a restored draft gets a new ID, since an unsent draft has no session. A failed write (storage full or disabled) is ignored. Images, tabs, and expanded folders are not persisted.
- **Restore — checked once at the boundary.** A parser turns the stored string into `SavedDraft[]` and discards anything malformed (not JSON, wrong shape, non-string fields); `Layout` seeds `drafts` from it with `createDraft(..., saved)`. Past that point code relies on the type. Two draft-vs-`oxd` facts are reconciled once `ox.ready()`: a draft whose workspace `oxd` does not list is dropped (existing effect, now gated on `ready()` — before the first workspace list the store is empty and every restored draft would be dropped); a `choice` whose harness, model, effort, or permission mode the catalog (`ox.state.harnesses`, `permission_modes`) does not offer is cleared to follow the defaults, so no draft shows a setting `oxd` would refuse. Dropping a draft rewrites storage through the persistence effect.
- **Races and lifecycle.** Reconnect: `ready()` flips false then true; the gate only defers dropping. Relay restart keeps `drafts` in memory as today. A second page/tab: each page writes the whole array on its own changes and ignores `storage` events; last writer wins. A draft whose creation succeeds is removed by `finish`, which rewrites storage; a draft whose creation fails has its text restored by the control, so it is persisted again once the text is back. While the prompt is outgoing the text is empty, so the row hides on navigating away and the existing "Reopen draft" toast covers the failure. Cleanup: workspace removal, creation, and Discard all remove from `drafts`, which is the only thing storage mirrors.
- **Settling / Claude Code / Trust boundaries:** no new wait, no Claude interaction. localStorage holds only text the user typed in this browser origin.

## Check your assumptions

1. **Discarding the open draft shows the blank page.**
   - **Plan:** Discard draft on the draft you are viewing leaves you on the empty page (no session selected), with no confirmation.
   - **Alternative:** Jump to the workspace's most recent session, or ask for confirmation first; costs an unexpected navigation or an extra click.
2. **Only drafts with typed text survive a reload.**
   - **Plan:** After a reload the sidebar lists drafts that had text. An empty draft you were looking at is gone, and a draft with only attached images is gone, since images are not saved.
   - **Alternative:** Also restore empty drafts (a row reading "Untitled" returns after every reload); costs sidebar clutter.

## Test plan

- Page, `e2e/workspace.spec.ts` (setup already has `newDraft`, `prompt`, `workspaceSection`, `openMenu`, `menuItem`):
  - Typing in a draft lists it first in its workspace with the prompt as its name; empty draft shows "Untitled".
  - Selecting a session while the draft is empty removes its row; with text keeps it, and clicking the row reopens the draft with its text.
  - The draft row sits above pinned and unpinned sessions (create a session first).
  - Discard draft removes the row; when selected, the page shows no composer.
  - Discard is disabled while creation is in flight (hold the `session/create` post by intercepting `/rpc`).
  - Reload keeps the draft with its text, harness/model/effort/permission mode, and Location; images do not return. New spec: no existing one reloads a draft (the ~869 spec expects the draft's tab to be lost, which still holds).
  - A stored draft for an unlisted workspace, and one whose model the catalog lacks, are handled after reload: seed `localStorage` with `page.addInitScript` before load; the first is not listed, the second opens with the default model.
  - Malformed `ox.drafts` is ignored.
- Existing "removing a workspace discards its draft" and "a draft holds Send until the session list loads" must still pass unchanged.
- Parser and catalog-check logic that has no page dependency goes in a Node test (`drafts.test.mjs`) if extracted to `src/drafts.ts`; add it to the `make test` list in `cmd/ox/web/AGENTS.md`.

## Implementation plan

1. `src/drafts.ts` (new): `SavedDraft` type, `parseDrafts(raw: string | null): SavedDraft[]`, `serializeDrafts(...)`, and the `ox.drafts` key. `drafts.test.mjs` covers parsing.
2. `NewSessionView.tsx`: `createDraft(workspaceId, ox, saved?)` seeds `control.setText`, `chosen`, `worktree`; add `Draft.saved()` returning the `SavedDraft` mirror (or `undefined` when the text is blank).
3. `App.tsx`: seed `drafts` from `parseDrafts(localStorage.getItem(key))`; persistence effect; gate the drop effect on `ox.ready()` and clear unoffered `choice`s there; `discard`; pass `drafts` (those selected or sendable) and `onDiscard` to `Sidebar`; allow `selected` to become `undefined` and clear the hash in `discard`.
4. `Sidebar.tsx`: `DraftRow`, `kind: "draft"` menu target and `draftItems`, rendered first in each workspace's `<ul>`.
5. `style.css`: `.circle-dashed` icon, draft row color, in the "nav" section using existing tokens; `style.test.mjs` must pass.
6. e2e specs above; run `make test` and `make e2e`; check the sidebar in headless Chrome through `make dev`.

## Requirement changes

- **Changed: Unsent text.**
  - Old: "**Unsent text.** Unsent text, in a session or in a workspace's new-session draft, and an approval's unsent answers survive switching views and reconnecting; a question form stays on the question the user left it on. Reloading the page discards them, and removing a workspace discards its draft."
  - New: "**Unsent text.** Unsent text, in a session or in a workspace's new-session draft, and an approval's unsent answers survive switching views and reconnecting; a question form stays on the question the user left it on. Reloading the page discards them, except what a draft keeps (see Drafts in the sidebar), and removing a workspace discards its draft."
- **Changed: Menus.**
  - Old: "**Menus.** A session's and a workspace's actions open from its menu button or by right-clicking it, and an unavailable action shows why."
  - New: "**Menus.** A session's, a draft's, and a workspace's actions open from its menu button or by right-clicking it, and an unavailable action shows why."
- **Added: Drafts in the sidebar.** "**Drafts in the sidebar.** A workspace's new-session draft shows in the sidebar above its sessions, with a dotted icon and the prompt typed so far as its name, or "Untitled" while nothing is typed. Leaving a draft with nothing typed removes it from the sidebar; one with text stays until it is sent or discarded. A draft's menu offers Discard draft, which removes the draft and its text. A draft's text and settings (harness, model, effort, permission mode, and where it runs) survive a reload; attached images do not."

## Documentation updates

- `docs/functional-requirements.md`: the three changes above.
- `cmd/ox/web/AGENTS.md`: add `drafts.test.mjs` to the list of Node suites `make test` runs (if the Node test is added).
- `docs/architecture.md`: check its web UI section for a statement that page state is memory only; correct it if present.
