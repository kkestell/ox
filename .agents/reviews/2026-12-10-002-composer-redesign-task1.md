# Composer redesign, task 1: zones, box, action cluster, keys

## Scope and coverage

Reviewed the staged change for task 1 of `.agents/plans/2026-12-10-006-composer-redesign.md` against the plan's task 1 section, its Decisions (including "Interim states"), and the brief's wireframes `.agents/briefs/composer-redesign/desktop.png` and `phone.png`. Code: `Composer.tsx`, `Composer.module.css`, `composer.ts`, `SessionDetail.tsx`, `NewSessionDetail.tsx`, `FollowUps.tsx`, `Attachments.tsx`, `PhoneLayout.module.css`, `tokens.css`, with their callers (`calls.ts` `sendPrompt`, `store.ts` `beginComposer`, `menu.ts`, `Menu.tsx`, `layout.ts`) and the changed Vitest and Playwright cases. Screenshots: the seven states in `.state/composer-task1/desktop/` and `.state/composer-task1/phone/`, each compared with the parts the plan names for it ([D18; A], [D19; B], [D20], [D2–D7, D11; C], [D12], [D27; I], [D26; I inset]).

As requested, no finding is fixed. Each one's fix label says whether its fix is simple or complex.

Gaps:

- The 40% editor cap and the keyboard-aware safe-area change were not checked on a device or in the iOS Simulator; the review relies on the work log's Safari run for them.

## Summary

| ID | Severity | Category    | Fix           | Title                                                        |
| -- | -------- | ----------- | ------------- | ------------------------------------------------------------ |
| F1 | Medium   | Correctness | Open · simple | Send and Queue take focus from the message box               |
| F2 | Low      | Intent      | Open · simple | Archived bar's Unarchive is plain, without the drawn emphasis |
| F3 | Low      | Intent      | Open · simple | Send menu does not highlight the row Return would choose     |
| F4 | Low      | Correctness | Open · simple | Queue button announces a menu its activation does not open   |
| F5 | Low      | Comments    | Open · simple | Stale "surface" comment and a stray blank line in the CSS    |

## F1. Send and Queue take focus from the message box

Medium · Correctness · Open · simple · `cmd/ox/web/src/Composer.tsx:218`

The old send button kept focus in the message box with `onMouseDown={… if (document.activeElement === editor.current) event.preventDefault() }`. The change keeps that guard on Stop (`Composer.tsx:205`) but drops it from the Send/Queue button. A click now moves focus out of the box on mousedown, and `submit` puts it back with `editor.current?.focus()` (`Composer.tsx:78`). On the phone every tap on ↑ or the queue button blurs the box, so the keyboard starts to close and then reopens, and the layout jumps twice on each send.

### Evidence

A temporary Playwright probe (since deleted) counted `blur` events on the textarea across one click of each button, with the box focused: Send 1, Queue 1, Stop 0, in both the desktop and phone projects.

### Fix

Give the Send/Queue `IconButton` the same `onMouseDown` guard that Stop has, or put it once on the cluster wrapper.

## F2. Archived bar's Unarchive is plain, without the drawn emphasis

Low · Intent · Open · simple · `cmd/ox/web/src/Composer.tsx:111`

[D27] and frame I draw **Unarchive** as the bar's filled button with an archive-restore icon. The bar renders a default `Button` with text only, so in both `archived.png` captures it reads as a secondary control beside "Archived". The overlay it replaces used `variant="prominent"`. The plan does not account for the change.

### Fix

Render `<Button variant="prominent">` with an `ArchiveRestore` icon before the label.

## F3. Send menu does not highlight the row Return would choose

Low · Intent · Open · simple · `cmd/ox/web/src/Composer.tsx:255`

[D12] notes "Highlighted row is ↵'s action" and draws **Queue for after this turn** highlighted. `Menu` focuses its first enabled item, but `Menu.module.css` marks an item only on `:focus-visible` or hover. A menu opened from the ▾ click, a right-click, or a long press therefore shows no highlighted row: neither `send-menu.png` marks one.

### Fix

Mark the queue item as the default, for example with a `MenuItem` flag that `Menu` renders with the hover background, or style `:focus` for this menu's first item.

## F4. Queue button announces a menu its activation does not open

Low · Correctness · Open · simple · `cmd/ox/web/src/Composer.tsx:223`

The Queue button sets `aria-haspopup="menu"`, but activating it queues the draft. Only a right-click or a long press opens the send menu. A screen reader announces a menu button, and activating it sends the message. On the desktop the ▾ button already carries `aria-haspopup` and opens the menu.

### Fix

Drop `aria-haspopup` from the Queue button.

## F5. Stale "surface" comment and a stray blank line in the CSS

Low · Comments · Open · simple · `cmd/ox/web/src/Composer.module.css:22`

The `.backCard` comment still says the card "tucks behind the next surface". The change renamed `.surface` to `.box`, and the plan's Names decision makes *box* the term. Removing `.followEditor .backCard` left two blank lines at `Composer.module.css:92-93`.

### Fix

Change the comment to "box" and delete the extra blank line.

## Checks run

- Compared all fourteen screenshots with the named wireframe parts. Every difference not listed above is covered by the plan: the old queued card and request cards (tasks 4 and 5), the strip's settings, no mode chip and the context ring on the cluster's last button (Interim states, tasks 2 and 3), no `/` button (task 7), and the locked, dimmed box while starting (Check your assumptions 3).
- Temporary Playwright probe for F1 (`npx playwright test` on a throwaway spec, both projects): 6 passed, reporting the blur counts above. The spec file was deleted afterwards.
- Lint, type check, Vitest, and the full Playwright suite were not rerun. They passed on this staged change before the review.

## Verdict

Task 1 delivers the three zones, the five cluster states, the send menu, the keys, the placeholders and hints, the archived bar, and the starting state as planned, with tests that cover them. F1 is a real regression in everyday phone use and should be fixed before the task is committed. F2 and F3 are visual gaps against the wireframes, F4 is an accessibility mislabel, and F5 is cleanup. Every fix is simple.
