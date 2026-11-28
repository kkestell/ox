# Show a session's worktree above the composer

## Goal

Nothing on the page shows whether a session runs in a worktree
([#172](https://github.com/kkestell/ox/issues/172)). Move the worktree control
above the composer: a new session's Location select goes there, and an existing
session shows its worktree there. Pad the rows above and below the composer so
their contents line up with the composer box's contents. Web client only.

## Related code

- `cmd/ox/web/src/NewSessionView.tsx` — the Location `Select` is in the `.settings` row under `PromptBox`.
- `cmd/ox/web/src/SessionView.tsx` — the `.composer` div holds `PromptBox` and a `.settings` row (`SettingsForm`, `Usage`). `props.session.worktree` is the worktree root (`ox.tsx`).
- `cmd/ox/web/src/style.css` — `.composer`, `.composer .box`, `.composer .settings` (negative side margin today), `.select`, `button.picker`, `button.usage`; the `.git-branch` icon (lucide) is already defined.
- `cmd/ox/web/src/FileTree.tsx` — already uses the `git-branch` icon.
- `cmd/ox/web/e2e/ui.ts`, `e2e/session.spec.ts` — `location` helper; tests at "a session created in a worktree…" and "a failed worktree creation keeps…".

## Decisions

- **Construction:** the location is derived from `session.worktree` in JSX; no new state.
- **Display (user's answer):** an existing session shows the same Location `Select` as the new-session view, above `PromptBox`, disabled, reading "Worktree" when `session.worktree` is set and "Local" otherwise. A worktree session's select has the worktree's full path as its `title`. Every session, local or worktree, has the row.
- **New session:** the Location `Select` moves from `.settings` to the row above `PromptBox`, in the same position, so the control the user picked stays in place once the session exists. Share the `locations` options between the two views.
- **Sidebar (user's answer):** no sidebar mark.
- **Alignment:** the rows above and below the box take the same side padding as the box's border plus padding (`--space-3` plus `--border-width`), reduced by what the row's own controls already inset (select/picker `--space-2` padding, the icon button's `(--control-height - --icon-size)/2`), so that the model select's harness icon sits over the paperclip glyph, the usage display's right edge sits over the send glyph's right edge, and the Location select's text lines up the same way on the left. Replace the `.settings` negative margin with padding from tokens; add no new literals. The implementer measures both in headless Chrome at desktop and phone widths (touch block sizes differ) and adjusts the token expression until they align.
- **Requirements:** "Worktrees" (see Requirement changes), approved by the user. Display is a function of the session list, so reconnects, a second page, and parking need no handling.
- **Concurrency:** the other worktree (#224, images in the transcript) may touch `SessionView.tsx` and `style.css` but not the composer; edits here stay inside the composer block and the composer/settings CSS.

## Test plan

- A worktree session shows a disabled Location select reading Worktree above the composer; a local session shows one reading Local — e2e, in `session.spec.ts` beside the existing worktree tests.
- Location select still present and defaults to Worktree above the composer in a new session; existing worktree specs use the `location` helper by role, so they keep passing unchanged.
- Alignment is checked by hand in headless Chrome at desktop and phone widths (specs may not use geometry arithmetic); report the views touched.

## Implementation plan

1. `NewSessionView.tsx`: move the Location `Select` out of `.settings` into a row above `PromptBox`.
2. `SessionView.tsx`: add the disabled Location select row above `PromptBox`, derived from `props.session.worktree`.
3. `style.css`: style the row above (composer section), replace the `.settings` negative margin with token padding, add the alignment padding, and cover the touch block.
4. `e2e/session.spec.ts`: the new test.
5. Check in headless Chrome through `make dev` at desktop and phone widths; run `make test` and `make e2e`.

## Requirement changes

- **Changed: Worktrees.** Old: "Before sending, the user can choose to run a new session in its own git worktree, the choice a draft starts with, or in the workspace directory. …" New: append "Above its composer, a session shows whether it runs in its own worktree or in the workspace directory." (approved)

## Documentation updates

None.
