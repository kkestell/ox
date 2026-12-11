# Composer redesign

## Goal

Replace the web client's composer with the approved three-zone design: the queue above the box, the box, and the session strip below it, on desktop and phone.

**Brief:** `.agents/briefs/composer-redesign.md`, with the wireframes `desktop.png` [Dn] and `phone.png` [Pn, frames A–I] and `rationale.md` in `.agents/briefs/composer-redesign/`.

The work is nine ordered tasks. Each is one implementation session and one review session, is committed on its own, and leaves the composer working and every test passing. No task changes `oxd`: the decisions below removed every part that needed a protocol change.

## Related code

All paths are under `cmd/ox/web/` unless they start with `docs/` or `scripts/`.

- `src/Composer.tsx`, `src/Composer.module.css` — the composer for a session and for a new-session draft (`NewSessionDetail.tsx`). Today: cards stacked above one surface, `+`, textarea, **Queue** and **Stop and send** buttons, one send-or-stop button with the context ring, and a status row.
- `src/composer.ts` — the composer's rules: `eligible`, `primary`, `sendOnReturn`, draft encoding. `src/useComposerKeys.ts` — Escape: closes the command menu, else stops the turn.
- `src/store.ts` (`composers`, `beginComposer`, `settleComposer`), `src/promptStorage.ts`, `src/drafts.ts` — the per-session draft with its images, kept across selection and reload. It already does what [D3] asks.
- `src/FollowUps.tsx` — the queued rows (a row opens a menu with Edit and Remove) and the in-place editor.
- `src/ApprovalCard.tsx`, `src/approval.ts` — the permission and question cards, rendered above the box, and their rules.
- `src/SettingsControl.tsx`, `src/settings.ts` — model button, model picker with an effort slider, permission mode icon button and menu.
- `src/StatusLine.tsx`, `src/usage.ts`, `src/statusFit.ts`, `src/useStatusFit.ts` — usage windows in the status row (desktop only), pace bands, and what the row drops when narrow.
- `src/CommandMenu.tsx`, `src/useCommandMenu.ts`, `src/commands.ts` — the `/` list: one flat list, prefix match.
- `src/Attachments.tsx`, `src/attachment.ts` — `+` button, thumbnails in a card above the box, `readImages` refusing a whole batch with one message.
- `src/Popover.tsx`, `src/Menu.tsx`, `src/menu.ts` (`useMenuTrigger`: right-click and long press), `src/SegmentedControl.tsx` (icon-only segments), `src/Dialog.tsx` (`Modal`), `src/layout.ts` (`useVisibleInsets`: `--visible-inset-bottom` follows the keyboard).
- `src/protocol.ts` — `Update` omits `time`, which every `session/update` and history entry carries.
- `tests/composer.spec.ts`, `tests/controls.spec.ts`, `tests/approvals.spec.ts`, `tests/drafts.spec.ts` — the Playwright coverage this plan rewrites. `tests/oxd.ts` and `scripts/screenshots.py` — the stand-in `oxd`.
- `docs/screenshots/*.json`, `docs/images/*` — scenes and the guide screenshots; nearly every one shows the composer.

## Decisions

- **Names.** The zones are the *queue*, the *box*, and the *strip*. The send and stop buttons are the *action cluster*; its menu is the *send menu*. The context and usage control is the *meter*. A permission request or question is a *request card*. Code, tests, and docs use these names; `.status`, `statusFit.ts`, and `useStatusFit.ts` become `.strip`, `stripFit.ts`, and `useStripFit.ts` in task 2.
- **Rules stay in modules.** `composer.ts` gains `cluster` (which of the five drawn states the action cluster is in), `returnAction` (`"queue"` in a working, unpaused session, else `"send"`), and `keyAction` (what a key in the box does). They replace `primary` and `sendOnReturn`. A working session that is paused keeps today's behavior: Return sends.
- **Escape order needs no new mechanism.** An open popover takes Escape and marks it handled, the queued-row editor stops it, and `useComposerKeys` stops the turn only for an Escape nobody handled. Task 1 adds the test.
- **Pickers.** A new shared `Picker` renders `Popover` on the desktop and a new shared `Sheet` (a bottom sheet with a grabber, a title, and a close button) on the phone. The meter, the mode list, and the model picker use it. Context menus stay `Menu` on both.
- **Usage at risk.** A usage window gets its own chip at 90% used, or when its use is 25 points or more ahead of the share of the window that has passed. The drawn rule, "on pace to run out before reset", is true of any window slightly ahead of pace, including one at 3% a few minutes in, so the chip would show most of the time. The 25-point band is the one the status row colors red today. The other three pace colors go; the popover's tick and "ahead of pace" or "behind pace" replace them.
- **Digit keys never fire from a text field.** [D28] draws 1–9 as picking an option whenever the reply is empty. A reply that starts with a digit would then allow the call. Digits act only while focus is outside the card's text fields; the card takes focus when it appears, so they work at once.
- **A digit on a question** picks that option and, for a single choice, moves to the next question. On the last question it only picks; Return submits.
- **The command token is drawn, not inserted.** The box stays a `<textarea>`. The layer that already mirrors its text for sizing becomes visible behind it and draws a chip around a leading `/name` that names a command or skill. Editing, selection, undo, and input methods are the textarea's own; Backspace deletes the name a character at a time.
- **The `/` button with text in the box** opens the unfiltered list, and the pick goes ahead of the text, which becomes its arguments.
- **Commands match anywhere in the name**, as [D13] draws ("code-**re**view"), not only at its start.
- **Error tiles name Ox's limits** (`attachment.ts`): a wrong type reads `.pdf · images only`, and a file that does not fit reads `14 MB · max 10 MB total`. Files are judged one at a time in order, so the ones that fit attach. Tiles live only in memory and are dropped when the message is sent.
- **The harness icon stays** on the model label. The strip's label is otherwise as drawn.
- **Interim states.** After task 1 the context ring circles the action cluster's last button and the status row is unchanged; task 2 replaces both with the meter. Until task 5 the request cards still stack above the box.
- **⌘⇧M** is bound with `metaKey || ctrlKey`. Task 3 confirms that Chromium and Safari deliver it to the page; if a browser keeps the chord, the task stops and reports instead of choosing another key.

## Check your assumptions

1. **Steer now on a queued row** [D1, P11]. **Changed: left out.** Queued rows have edit and remove. The send menu's **Steer now**, for the text in the box, stays.
2. **Reply sent with Allow** [D22, P18]. **Changed: the reply goes with Deny only.** The field keeps its placeholder, "Tell the agent what to do instead", and **Allow** is dimmed while it holds text, so a reply is never dropped silently.
3. **Writing a draft while the session starts** [D26, P27]. **Changed: the box stays locked** during creation and shows the spinner and "Starting session…" in place.
4. **Mode descriptions and the inverted chip** [D8, D16]. **Changed: neither.** The chip always shows the mode's name; the list shows names and icons under "When does the agent ask first?".
5. **Decline on a question** (not drawn). **Kept:** a quiet **Decline** stays at the start of the question card's button row.
6. **"Updated" time in the usage popover** [D17, P21]. **Kept:** shown, from the time Ox received the session's latest usage reading.
7. **Model picker shortcut** [D28]. **Changed: no shortcut.** Click or tap the model label, or Tab to it and press Return or Space.
8. **Editing a queued message on the phone** [P10]. **Changed: edit in the box.** Tapping the row opens its text and images in the box. A bar names the row and offers **Cancel**; **Save** replaces send. Either returns the earlier draft with its images. The desktop keeps the in-place editor [D21].

## Implementation plan

Each task lists the parts it delivers, its changes, its Vitest and Playwright cases, and the screenshots its Playwright tests save with `page.screenshot({ path: info.outputPath(…) })` in both projects. The reviewer compares the desktop project's files with the named parts of `desktop.png` and the phone project's with the named frames of `phone.png`. A screenshot is evidence for the reviewer, never an assertion.

### 1. Structure: zones, box, action cluster, keys

**Delivers** [D2 thumbnails in the box, D3, D4, D6, D7, D11, D12, D18, D19, D20, D26 locked, D27, D28: ↵ ⇧↵ ⌘↵ ⌘⇧↵ esc] and [P1, P2, P4, P9, P12, P13, P26, P27 locked].

- `Composer.tsx`, `Composer.module.css`: three zones in fixed places. The queue slot holds `followUps` (and, until task 5, the request card). The box holds the thumbnails row, the text, and a control row: `+`, a hint, the action cluster. The strip holds today's settings and usage. An archived session renders one bar, "Archived" with **Unarchive**, in place of the box and strip; the overlay goes.
- The text grows to 40% of the visible viewport's height, then scrolls. The cap is computed from the layout viewport less `--visible-inset-top` and `--visible-inset-bottom`, so it shrinks with the phone's keyboard. The home-indicator inset applies only while `--visible-inset-bottom` is zero.
- Action cluster, from `cluster`: idle and empty, a dimmed ↑; idle with a draft, ↑; starting (a draft being created), a spinner with "Starting session…" beside it ("Starting…" on the phone); working and empty, stop alone; working with a draft, stop beside the queue button, which on the desktop is split with ▾.
- Send menu, a `Menu` from ▾, right-click, or long press on the queue button: **Queue for after this turn** ↵, **Steer now** ⌘↵, **Stop and send** ⌘⇧↵, the shortcuts as each item's `detail`. It replaces the **Message Actions** menu and the **Queue** and **Stop and send** buttons.
- Keys, from `keyAction`: on the desktop Return takes `returnAction`, ⇧Return is a new line, ⌘Return sends into the running turn (the same as Return when idle), ⌘⇧Return stops and sends while working, and none acts during composition. On the phone Return is a new line and the button takes `returnAction`. Option+Return goes.
- Placeholders: "Write to the agent · / for commands" idle and "Queue a follow-up · ⌘↵ steers now" working; the phone drops the part after the dot. Control-row hints on the desktop: "↵ queues · ⌘↵ steers" with a draft while working, "esc stops" without one.
- `SessionDetail.tsx`: one `onSubmit(kind)` in place of `onSend` and `onSecondary`. `composer.ts`: `cluster`, `returnAction`, `keyAction`; `primary` and `sendOnReturn` go (`FollowUps.tsx` takes `keyAction`'s Return for Save).
- `tokens.css`: tokens for every new value, here and in each later task.

**Vitest** (`composer.test.ts`): replace "sends only for desktop Return without shift or composition" with the `keyAction` table (layout × Return, ⇧, ⌘, ⌘⇧, composing); extend the `send | queue | stop_and_send` eligibility matrix with `cluster`'s five states and `returnAction` for idle, working, paused, archived, pending, and reading attachments.

**Playwright**:
- `composer.spec.ts` "edits multiline text…": idle placeholders, the 40% cap keeps the action in view, Return sends when idle.
- Replace "steers and stops a working turn…": while working, Return sends `session/queue_follow_up`, ⌘Return `session/send`, ⌘⇧Return `session/stop_and_send`; stop alone with an empty box; Escape closes the open send menu and leaves the turn running, and a second Escape stops it. Phone: Return adds a line, the queue button queues, long press opens the send menu.
- "queues separate turns…", "replaces working input: …", and "restores … when the request reaches the session after its turn ends": drive the send menu and the keys in place of the removed buttons.
- Replace "offers Unarchive instead of editing…": the bar is shown, and no message box, settings, or usage.
- `drafts.spec.ts` "locks a pending create…": the spinner and "Starting session…" show while the create is pending.
- Every other spec that sends in a working session takes the new default.

**Screenshots** (`composer.spec.ts`, `drafts.spec.ts`): `idle.png` [D18; A], `typed.png` [D19; B], `working-empty.png` [D20], `working-typed.png` [main drawing D2–D7, D11; C], `send-menu.png` [D12], `archived.png` [D27; I], `starting.png` [D26; I inset].

### 2. Meter: context and usage

**Delivers** [D10, D17, D24, D25] and [P7, P20, P21, P22].

- `Sheet.tsx`, `Picker.tsx` (new, shared) with their CSS modules.
- `usage.ts`: `UsageStatus` gains `usageAt`, the `time` of the usage update the windows came from (`protocol.ts` adds `time` to `Update`). `reading` returns the percent used, the share of the window passed (the tick), ahead or behind, and the reset text ("resets in 2h 14m" under a day, else "resets Thu 09:00"). `meter(status, now)` returns the context figure and whether it warns (85% or more), and the windows at risk, per Decisions. The four `Pace` bands go.
- `Meter.tsx` (new) in the strip: a ring and percent when context is reported, a gauge icon when only usage is, nothing when neither; inverted at the warning; one chip per window at risk ("5h 94%"). It opens the `Picker` "Context and usage" (sheet title "Session"): context percent, tokens, and bar; each window with percent, bar, tick, pace words, and reset; "│ = even pace · updated 1 min ago".
- Remove `StatusLine.tsx` and its CSS, the ring on the action cluster, and the summary on the send button. Usage reaches the phone through the sheet.
- `stripFit.ts`, `useStripFit.ts` replace `statusFit.ts`, `useStatusFit.ts`: the strip drops the effort, then the meter's percent.

**Vitest**: `usage.test.ts` replaces its three cases: context warns at 85 and not 84; a window is at risk at 90% used and at 25 points ahead, not at 89 and 24; the tick clamps to the window; pace words on either side of the tick; both reset forms and `reset`; the age text. `stripFit.test.ts` replaces `statusFit.test.ts`: effort goes first, then the percent. `store.test.ts` "replaces selected settings and readings at the snapshot boundary": the usage time comes from history and from a live update.

**Playwright** (`controls.spec.ts`): replace "shows and clears live readings…": the meter shows the percent, opens the popover (sheet on the phone) with context and both windows, updates on a minute tick, becomes the gauge when context is withdrawn, and goes when usage is too. New "warns without opening": 92% context and a 94% five-hour window show the inverted meter and the "5h 94%" chip. Replace "a narrow chat drops reset times, then the effort level…" with the new order, on the desktop. `composer.spec.ts`: drop the ring's description from the send button's assertions.

**Screenshots** (`controls.spec.ts`): `meter.png` [D10; A], `meter-open.png` [D17; F], `meter-warning.png` [D24], `strip-narrow.png` [D25].

### 3. Strip settings: mode chip and model picker

**Delivers** [D8 named, D9, D15, D16 names only, D28: ⌘⇧M, Tab stops, type-ahead] and [P5, P6, P14, P15, P16].

- `SettingsControl.tsx`: the mode chip leads the strip with its icon, name, and chevron, and is never dropped. It opens a `Picker` "When does the agent ask first?" listing the modes with icons and a check. The model label follows: model bold, effort dim.
- Model picker in `Picker`: search focused on open in both layouts; models under a heading per harness (`settings.ts` groups the choices); a check on the current one; the list scrolls and the effort stays at the foot as "Effort · <model>".
- Effort is a `SegmentedControl`, which takes text labels as well as icons. A click or ←→ chooses. It shows when the model offers two or more levels. The slider and its tokens go.
- ⌘⇧M opens the model picker while the composer is active. `Menu.tsx` gains type-ahead: a letter focuses the next item starting with it.

**Vitest**: `settings.test.ts` "lists draft model pairs by harness…" asserts the groups; "matches models by name or harness" keeps filtering across groups.

**Playwright** (`controls.spec.ts`): "selects one catalog setting at a time on a parked session": the chip shows the mode's name, the mode list has its heading, effort is chosen from the radio group, ⌘⇧M opens the picker with search focused, a letter moves through a menu; on the phone each opens as a sheet. "shows the server-held choice…" and "a refused configure…" follow the new controls. "missing models remain displayed; the effort slider shows only…" becomes the segmented control. `drafts.spec.ts`: a draft's picker lists every harness under its heading.

**Screenshots** (`controls.spec.ts`): `strip.png` [D8, D9; A], `mode-list.png` [D16; P5's sheet], `model-picker.png` [D15; D].

### 4. Queue

**Delivers** [D1 without Steer now, D21, D28: ↑] and [P10].

- `FollowUps.tsx`: header "Queued · n · each sends as its own turn when this one ends" ("Queued · n" on the phone). Each row: its number, text, image count, **Edit**, and **Remove**. On the phone a tap on the text edits. The row menu goes. The editor is as today, with "esc" and "↵" beside **Cancel** and **Save** on the desktop.
- `composer.ts` `queueView(rows, expanded, editing)`: past three rows the queue shows "Queued · n ›", a button that expands it; a row being edited keeps it expanded.
- ↑ in an empty box, with the command menu closed, opens the last row's editor. `SessionDetail.tsx` passes the opener from `FollowUps` to `Composer`, as it passes `jump`.

**Vitest** (`composer.test.ts`): `queueView` at three and four rows, expanded, and editing. "patches only changed follow-up fields…" stays.

**Playwright** (`composer.spec.ts`): rewrite "queues separate turns and edits only until handoff" for the row buttons; four rows collapse and expand; ↑ in an empty box edits the last row, and with text it moves the caret; Escape cancels the edit and the turn keeps running; the phone edits by tapping the text.

**Screenshots** (`composer.spec.ts`): `queue.png` [D1; C], `queue-editing.png` [D21], `queue-collapsed.png` [D1 note].

### 5. Request cards take the box's place; permission card

**Delivers** [D22, D28: 1–9] and [P17, P18, P19].

- `Composer.tsx`: while a request waits, the request card renders in the box's place, under the queue and above the strip. The draft stays in the store and returns, focused, once no request waits. Escape still stops the turn.
- Permission card: title, "1 of 2" when several wait (`store.ts` counts the session's approvals), the command or input, the reply field, **Deny** `2` and **Allow** `1`. Return in the reply denies with it. **Allow** is disabled while the reply holds text. Digits follow Decisions. The hint reads "↵ in the reply denies with it · draft kept". On the phone **Allow** and **Deny** stack at full width.
- The question card moves with it, otherwise unchanged until task 6.

**Vitest** (`approval.test.ts`): `permissionKey(digit, reply, inField)` allows on 1 and denies on 2 only outside a field with an empty reply. `store.test.ts`: the count of waiting requests.

**Playwright**: `approvals.spec.ts` "allows exact input, denies by button and Return…": the message box is absent while the request waits and returns with its draft and focus; `1` and `2` answer; a digit typed in the reply is text; **Allow** is disabled with a reply. "keeps the front response on nonfront cancellation…": "1 of 2" follows the queue of requests. `composer.spec.ts`: replace "sends while a permission/question is pending and restores a second queued send" with "keeps the draft while a request waits and returns it after".

**Screenshots** (`approvals.spec.ts`): `permission.png` [D22; E].

### 6. Question card

**Delivers** [D23, D28: 1–9] and [P23, P24].

- `ApprovalCard.tsx`: one step per question. The header shows the current question's header, the others marked answered or not, and "1 of 3". Options are checkboxes with "choose any" for a multiple choice and radios otherwise, numbered. "Other…" is a text field in the list that selects itself when typed into. **Decline**, **Back**, and **Next** (Return), which reads **Submit** on the last step.
- `approval.ts`: typing in Other selects it; `pickDigit` per Decisions, with the digit after the last option focusing Other; `questionMarks` gives the header's answered marks.

**Vitest** (`approval.test.ts`): extend "keeps single and multiple choices across steps…" with typing in Other, `pickDigit` on single, multiple, and last steps, and `questionMarks`.

**Playwright** (`approvals.spec.ts`): "navigates questions, chooses Other and multiple options, and declines": digits pick and advance, typing in Other selects it, the header marks answered questions, **Decline** answers; "keeps the question and its buttons in view while the options scroll" stays; the phone's rows and buttons are reachable with the keyboard up.

**Screenshots** (`approvals.spec.ts`): `question.png` [D23; G], `question-single.png` [D23 note].

### 7. Commands and skills

**Delivers** [D5, D13, D28: /] and [P3, P25].

- `Composer.tsx`: a `/` button beside `+`. `useCommandMenu.ts`: the button opens the list unfiltered; the pick goes ahead of the box's text.
- `commands.ts`: `matchingCommands` matches anywhere in the name and returns the Commands and Skills sections with each name's matched range; `commandToken(text, commands, skills)` names the leading command.
- `CommandMenu.tsx`: two headed sections, a terminal icon for commands and sparkles for skills, the match in bold, the description dim, and on the desktop the footer "↑↓ choose · ↵ or tab insert · esc close". On the phone the list sits above the box.
- The token chip, per Decisions.

**Vitest** (`commands.test.ts`): replace "matches only whole slash tokens…" with matching anywhere, sections, and ranges; add `commandToken` for a command, a skill, an unknown name, and a name still being typed.

**Playwright** (`controls.spec.ts`, "command completion"): "filters, navigates and completes without sending" gains the sections, the bold match, the token, and the `/` button with and without text; the other three cases keep their behavior under the new list.

**Screenshots** (`controls.spec.ts`): `commands.png` [D13; H], `command-token.png` [D13's box].

### 8. Images

**Delivers** [D2, D14, D28: ⌘V] and [P8].

- `attachment.ts`: `readImages` judges each file and returns the images that attach and a rejection, with its reason, for each that does not. `composer.ts` `Editor` gains `rejected`, memory only; `promptStorage.ts` fills it and clears it on send.
- `Attachments.tsx`: an error tile per rejection, with its reason and limit and a dismiss button; a thumbnail opens the image at full size in a `Modal`. The follow-up editor shows the same tiles in place of its alert.
- `Composer.tsx`: dragging files over the composer shows "Drop images to attach" over the box, and a drop attaches as a paste does.

**Vitest**: `attachment.test.ts` replaces "accepts exactly the cap and refuses a larger batch before reading bytes": a file past the cap is rejected and the ones before it attach; a wrong type is rejected by its bytes; both reasons read as in Decisions.

**Playwright** (`composer.spec.ts`): "pastes images into a working session…" stays; new: a rejected file shows its tile and reason, is dismissed, and is never in the request; a drop attaches; a thumbnail opens and closes the full-size view. `drafts.spec.ts`: the image-only first prompt still creates once.

**Screenshots** (`composer.spec.ts`): `images.png` [D14; B], `drop-target.png` [D14], `image-view.png` [D2 note].

### 9. Docs, screenshots, brief

- Update the documents under Documentation updates.
- `docs/screenshots/*.json`: fix every step that names a removed control ("Permission Mode: Auto", "Model: Opus 5.5, High", **Queue**, **Stop and send**), and give the usage scenes a context figure and a window at risk. Run `make screenshots`, check both themes at both widths, and replace every file in `docs/images/` that shows the composer.
- Drive the composer in Safari in the `Ox` iOS Simulator through frames A–I: the keyboard up and down, each sheet, a request card with its reply focused, and long press on the queue button.
- Delete `.agents/briefs/composer-redesign.md` and `.agents/briefs/composer-redesign/`.

**Screenshots**: the `make screenshots` output for `usage-model`, `permissions-mode`, `permissions-approval`, `question`, `follow-ups`, `steering`, `stop-and-send`, `skills`, `new-session`, and `parity-archived`, desktop and phone, against the whole of `desktop.png` and `phone.png`.

## Test plan

Each task's cases are listed with it. Across tasks:

- A rule is tested in Vitest where its module holds it (`composer.ts`, `usage.ts`, `stripFit.ts`, `approval.ts`, `commands.ts`, `attachment.ts`, `settings.ts`); Playwright covers each drawn state and each interaction, the desktop in Chromium and the phone in WebKit.
- Every case replaces or extends the named existing test, whose scene already reaches the state. The new tests are the ones marked new: the meter's warning (no scene reports context at 92% with a window at risk), and rejected files, drop, and the full-size view (no test attaches a file Ox refuses).
- A task that removes a control removes the tests of it in the same commit: Option+Return and the **Queue** and **Stop and send** buttons (task 1), the usage windows in the status row and the ring (task 2), the effort slider (task 3), the row menu (task 4), sending while a request waits (task 5).

## Documentation updates

All in task 9.

- `docs/interface.md`: Layout and On a phone (the send menu, the queue, usage on the phone), Keys (Return queues while working, ⌘Return, ⌘⇧Return, ↑, ⌘⇧M, digits on a request; Option+Return goes), "Status line" becomes the session strip, "Context ring" becomes the meter with its thresholds.
- `docs/usage.md`: steer, queue, and stop; model and effort; attaching images and rejected files; commands and skills.
- `docs/permissions.md`: the mode chip; a request takes the message box's place and the draft returns; digits; **Allow** with a reply; the question card.
- `docs/getting-started.md`, `docs/harness-support.md`: the mode chip's wording and the "Context ring" row.
- `docs/dev/web-client.md`, under Decisions: a waiting request takes the box's place because only the answer moves the session on, and the draft stays in the store; pickers are popovers on the desktop and sheets on the phone.
- `docs/dev/documentation.md`: only if a scene gains a field.
