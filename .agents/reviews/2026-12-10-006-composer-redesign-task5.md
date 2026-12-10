# Composer redesign, task 5: permission card

## Scope and coverage

Reviewed the staged task 5 changes against `.agents/plans/2026-12-10-006-composer-redesign.md`, the handoff brief `.agents/briefs/composer-redesign.md`, D22/D28, and phone E (P17–19). Assumption 2 is settled: only Deny takes a reply; Allow dims while the reply contains text. Reviewed the request and draft lifetimes, keyboard handling, queue and strip, and changed tests. No fixes made. Tasks 1–4, the task 6 question redesign and the task 9 guide updates are outside this review.

### Measurement convention

Compared both `permission.png` and `permission-reply.png` in `.state/composer-task5/{desktop,phone}/`, `desktop/queue.png` in `.state/composer-task4/` (also checked its phone counterpart), and the approved `desktop.png`/`phone.png` in `.agents/briefs/composer-redesign/`. Measurements below are **CSS px** unless marked **image px**. The wireframe PNGs are 1×, desktop captures 2×, phone captures 3×. Coordinates start at the top left; ends are exclusive. Used the original PNGs for painted edges and the corresponding DOM rectangles for line boxes and hit targets. The two reply states have the same geometry in each layout.

| Card | Outer rectangle (x, y; width × height) | Content width | First row starts inside outer edge (left, top) |
| --- | --- | ---: | --- |
| D22 | 48, 2103; 340 × 185 | 312 | 14, 12 |
| Desktop | 460.5, 679.8; 800 × 176.2 | 782 | 9, 9 |
| E | 429, 1262; 300 × 254 | 272 | 14, 14 |
| Phone | 16, 452; 370 × 270 | 352 | 9, 9 |

The design calls for replacing the box, not hard-coding the width of the illustrated card. Both captures use the right outer box footprint, including the application's 1 px border and 18 px radius (the illustrative cards use 2 px borders and radii of 14/22). The defects are *inside* that footprint.

**Strip and meter.** The missing 42% is scene data, not a hidden meter. `cmd/ox/web/tests/approvals.spec.ts:33–43,130–143` seeds approvals, not a context or usage reading for `a`. `Composer.tsx:91,288–294` renders the meter outside the box/card branch if either reading exists. Injected **420/1000** tokens without answering: the meter showed **42% alongside the still-open card**, in Chromium and phone WebKit. The mode and model are likewise the fixture's values, not the Manual/Opus examples. For reference, the first painted mode-chip edge sits 8 px below the card on both layouts, versus 6 px in D22 and 13 px in E; that is the unchanged task 1–3 strip spacing, not a task 5 shift. The approved Deny-only placeholder change and the disabled Allow state are not findings.

**Coverage limit:** inspected the dark supplied captures and reproduced the interaction findings against the stand-in; no new Simulator, light-theme, lint, or full-suite run. Did not review later question-card behavior.

## Summary

| ID | Severity | Category | Fix | Finding |
| --- | --- | --- | --- | --- |
| F1 | High | Correctness | Open · simple | A model-search digit can approve a different request |
| F2 | Medium | Correctness | Open · simple | A pending request disables phone queue removal |
| F3 | Low | Intent | Open · simple | Card copy starts 6 px left of and above the box's text inset |
| F4 | Low | Intent | Open · simple | The desktop hint occupies the action row instead of a footer |
| F5 | Low | Intent | Open · simple | The shield and count trade positions in the heading |
| F6 | Low | Intent | Open · simple | The command loses its inset panel |
| F7 | Low | Intent | Open · simple | The reply loses its field outline and inner gutters |
| F8 | Low | Intent | Open · simple | Action shapes, gaps and desktop shortcut badges differ |

## F1. A model-search digit can approve a different request

High · Correctness · Open · simple · `cmd/ox/web/src/ApprovalCard.tsx:50–55,93–97,125–131`

An arriving front permission takes focus even from a live interaction **outside** the box it replaces. The field-target check then sees the permission form, not the search field the user was typing into. This can authorize a tool call without an intentional answer.

### Evidence

Chromium, two requests waiting. Opened the strip's Model picker and entered `5.` in its focused search. Sent a remote `approval_cancelled` for the first request. The second card mounted, the picker disappeared (`Popover.tsx:72–78` closes on focus leaving), and the active element became `Permission request`. Typing the next character, `1`, produced **one `session/approve` for `r2`, `behavior: "allow"`, `updatedInput: {path: "second"}`**. There was no click, Tab, or other deliberate move into that card. The reverse transition also forcibly focuses the message box at `Composer.tsx:108–112`.

### Fix

Preserve focus owned by an open picker or other surviving text editor. Transfer focus when replacing the user's active box/card, or when focus has fallen back to the page, not out of a surviving interaction. Keep automatic digit activation in the ordinary card-arrival case. Cover the remote transition with search focused: the digit must stay in search and send zero approvals.

## F2. A pending request disables phone queue removal

Medium · Correctness · Open · simple · `cmd/ox/web/src/SessionDetail.tsx:41–46`, `cmd/ox/web/src/FollowUps.tsx:51–56`

The phone needs to suspend **editing in the box**, not removing a queued message. The code disables the entire queue. A user cannot withdraw a stale follow-up before answering; the answer can let the turn finish and the queue hand that message off.

### Evidence

Used the same live scene with one queued row and two pending permissions. **Remove queued message 1** was enabled on desktop and disabled on phone. After the two cancellations it was enabled on both. `useFollowUps.ts:74–76,96` derives the shared `editable` flag from the argument that `SessionDetail` turns off; the × consumes that flag despite needing no editor. P10 retains × to remove; task 5 replaces only the box.

### Fix

Separate whether the queue can change from whether its editor can borrow the box. Leave Remove enabled for otherwise removable rows while the card waits. Exercise removal with a waiting card in the existing queue/request scene.

## F3. Card copy starts 6 px left of and above the box's text inset

Low · Intent · Open · simple · `cmd/ox/web/src/ApprovalCard.tsx:113,138–145`, `cmd/ox/web/src/Composer.module.css:180–190,209–217`

The work log measures the normal **field rectangle**, not where its text starts. `.box` contributes 8 px of padding; the message textarea contributes **another 6 px**. The permission title, description and command get only the first 8. The outer padding is even, but the apparent alignment is not.

### Evidence

- **Desktop left:** both outer edges are x=921 image px. The first bright title pixel is x=940, against x=952 for “Check the caller first.” in task 4. That's **19 vs 31 image px from the edge**, a **12 image px / 6 CSS px** difference, not an estimated 14 vs 24. Layout origins are 9 vs 15 CSS px from the outer edge. D22 starts content 14 px in.
- **Desktop top:** the card begins at y=1360 image px, title ink at 1386; the box begins at y=1552, prompt ink at 1590. That's **26 vs 38 image px**, again **6 CSS px**. The first card row begins 9 CSS px from its outer top, vs 12 in D22. The normal message line box starts 15 px from its outer top.
- **Desktop bottom:** the buttons end at y=1694 image px; card and box interiors both end at 1710. Thus the **16 image px / 8 CSS px** below the target already match the task 4 control row (0 difference). The painted Stop disc ends at 1686, 8 image px above the split button's painted bottom; don't confuse the disc and hit target. D22 leaves 34 px from button bottom to card bottom because there is a footer (F4), vs 9 px here.
- **Phone:** outer x=48, title ink x=76, normal box copy x=96 image px; differences in side bearings account for the extra 2 image px beyond the **18 image px / 6 CSS px** layout displacement. Top ink is 43 vs 62 image px inside the respective outer edges. The controls end at y=2139 with 24 image px to the interior bottom at 2163 (8 CSS px); E has 12 px of interior bottom padding. Both layouts give controls 5 px less side inset than their wireframe (9 vs 14 from outer edge). E also has 5 px more outer top/bottom inset; D22 has 3 px more top inset.

### Fix

Use the box's **text** inset as the reference for the leading card content, not the textarea's border box. Set the header, detail panel, field and actions on shared layout edges; handle the footer separately. Do not move the normal composer or indiscriminately add 6 px below its controls to fix a text alignment error.

## F4. The desktop hint occupies the action row instead of a footer

Low · Intent · Open · simple · `cmd/ox/web/src/ApprovalCard.tsx:161–165`, `cmd/ox/web/src/ApprovalCard.module.css:112–119`

The wording **“↵ in the reply denies with it · draft kept” is exact**. Its placement is not. D22 puts it left aligned, below the right-aligned button row. In both desktop captures it is left of the buttons, vertically centered on them.

### Evidence

D22 (`desktop.html:394–398`): buttons end at y=2254; hint starts at 2260, **+6 px**. Actual: buttons end at y=847; hint line starts at 823.5, **−23.5 px**, a **29.5 px** difference relative to the buttons. The actual hint and actions share midpoint y=831. No hint is drawn on E and none is shown on the phone.

### Fix

Give the desktop hint its own line after the actions, with the drawn 6 px gap. Keep the approved text verbatim.

## F5. The shield and count trade positions in the heading

Low · Intent · Open · simple · `cmd/ox/web/src/ApprovalCard.tsx:139–143`, `cmd/ox/web/src/ApprovalCard.module.css:40–55`

D22 and E read **shield, title, flexible gap, count**. The captures read **title, flexible gap, count, shield**. For this shell request the heading also says “Allow Shell?” instead of the drawn “Run a command?”.

### Evidence

Coordinates relative to the card's left edge: D22's shield, title start at **14, 40 px**; desktop's at **773, 9 px**. E's start at **14, 42 px**; phone's at **337, 9 px**. The count ends **35 px** inside the desktop edge and **41 px** inside the phone edge, instead of the drawn **14 px** on both. Desktop shield size is 18 px as drawn; phone is **24 vs 20 px**. The “1 of 2” value itself is correct and disappears when only one request waits.

### Fix

Lead with the shield, then the title, and align the count to the trailing content edge. Use the drawn shell question for a command and retain informative tool-specific headings for other inputs and unsupported requests.

## F6. The command loses its inset panel

Low · Intent · Open · simple · `cmd/ox/web/src/ApprovalCard.module.css:34–38,75–86`, `cmd/ox/web/src/ApprovalCard.tsx:144–150`

The text the user is about to authorize blends into the rest of the card. The diff removes `.detail` from the padded, filled panel rule. D22 and E both distinguish the executable input with a rounded, filled block.

### Evidence

D22's 312 × 33 px block has **8 px horizontal / 6 px vertical padding** and 6 px radius. E's 272 × 40 px block has **10 / 8 px** and 8 px radius. The live `<pre>` and its parent have identical bounds: desktop **782 × 28**, phone **352 × 36**, **0 / 0 px** padding, no radius or contrasting fill. Header-to-detail gap on desktop is 32 px (8 + 16 px description + 8), vs 6 px in D22; on phone 36 px (8 + 20 + 8), vs 8 px in E. The separate `Inspect command` is real request data; the wireframes only illustrate the command. Detail-to-reply gap is 8 px on both, vs 6 px in D22 and 8 px in E.

### Fix

Restore a distinct, padded command/input panel and preserve scrolling and all supplied information. Group the description with the details rather than dropping it to match placeholder bars.

## F7. The reply loses its field outline and inner gutters

Low · Intent · Open · simple · `cmd/ox/web/src/ApprovalCard.module.css:58–73`

The reply looks like a separator with text between two lines. D22 and E draw a field with four sides, rounded corners and space between each side and the text. The typed state changes the lower rule, not the field shape.

### Evidence

| | D22 → desktop | E → phone |
| --- | --- | --- |
| Top/bottom border; side border | 2; 2 → 1; 0 px | 2; 2 → 1; 0 px |
| Corner radius | 7 → 0 px | 12 → 0 px |
| Horizontal padding (excluding border) | 8 → 0 px | 12 → 0 px |
| Type size | 12 → 13 px | 16 → 17 px |
| Field size | 312 × 42 → 782 × 32.2 px | 272 × 44 → 352 × 44 px |

The phone height **matches** (132 image px). Of its 80 px extra width, 70 comes from the wider outer card and 10 from the two smaller side insets (F3); it still spans the full content width. On desktop the longer drawn placeholder wraps to two lines in the narrower wireframe; a one-line live field is reasonable. The approved placeholder is not a copy defect.

### Fix

Restore the outlined reply field, inline padding and rounded corners using application tokens; retain room for editing and a visible focus state. Keep the Deny-only semantics and phone's 44 px height.

## F8. Action shapes, gaps and desktop shortcut badges differ

Low · Intent · Open · simple · `cmd/ox/web/src/ApprovalCard.module.css:112–124,139–142,233–245`, `cmd/ox/web/src/ApprovalCard.tsx:103–106,161–165`

Both layouts use pills instead of the rounded rectangles shown; the desktop key legends are bare dim digits instead of separate keycaps. Order is correct: **Deny 2, Allow 1** on desktop; **reply, Allow, Deny** on phone. Allow remains first and is dimmed, not moved, when a reply is typed.

### Evidence

- **Desktop:** the drawn Deny and Allow are about **72 × 26** and **80 × 26 px**, with **6 px** between, **8 px** corner radius and a **2 px** outline. Actual: **68.75 × 32** and **68.42 × 32 px**, **8 px** gap, **16 px** effective pill radius, no Deny outline. Key legends occupy **7.78 × 16** and **5.97 × 16 px** rather than D22's roughly **17 × 18 px** bordered badges (1 px sides, 2 px bottom). Actual button type is 13 vs 12 px; digit type 13 vs 11 px.
- **Phone:** E's reply, Allow and Deny are each **272 × 44 px** at y=1352, 1406, 1458. In both captures each is **352 × 44 px** (1056 × 132 image px), at y=565, 617, 669. Relative gaps **10/8 px → 8/8 px**: Allow sits **2 px too close** to the reply; the button-to-button gap matches. Effective button radius **12 → 22 px**; Deny's outline **2 → 1 px**; button type **14 → 17 px**. See F3 for the width difference after accounting for viewport width.

### Fix

Use tokenized permission-specific action shapes, restore visible keycaps and Deny's outline, and give the phone action stack its distinct gap from the field. Keep the full-width 44 px targets and the current option order; do not change the task 6 question controls in this fix.

## Checks run

- Read the staged diff and traced the store count/front request, answer and cancellation paths, focus, queue flags and strip condition through their callers. Checked the brief, rationale, plan, task 5 work log and relevant architecture/web-client guidance.
- Inspected the original and cropped PNGs. Measured image-pixel runs and glyph bounds with ImageMagick and RGB scans; cross-checked the layout in the wireframe HTML and in the same live permission scene at 1440 × 900 / 402 × 778 CSS px.
- Ran focused stand-in browser probes using the existing task 5 relay (no build). Reproduced F1 in Chromium and compared F2 and the live 42% meter in Chromium and WebKit. No original files changed by these checks.

## Verdict

Do not commit as staged. A digit meant for model search can approve a tool (F1), and the phone unnecessarily locks queue removal (F2). The replacement occupies the right box, but its internal edges, footer and controls still differ from the approved cards (F3–F8). All findings remain open for the fix session.
