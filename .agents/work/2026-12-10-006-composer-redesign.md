# Composer redesign: box and action cluster

## Plan

`.agents/plans/2026-12-10-006-composer-redesign.md`, task 1 only.

## Summary

The box now holds images, text, and its action row between the queue and the existing settings strip. Working drafts queue by default; steering and replacement are explicit actions. Starting locks the draft in place. Archived sessions show only the archive bar. The meter, request-card replacement, and remaining tasks are untouched.

## Checks run

From `cmd/ox/web/`:

- `npm run lint` (Biome and `tsc`) — passed. Removed a mouse handler from a noninteractive wrapper after the first lint check.
- `npx vitest run` — 266 passed in 27 files.
- `npx playwright test composer.spec.ts drafts.spec.ts approvals.spec.ts controls.spec.ts transcript.spec.ts sidebar.spec.ts --workers=6` — 123 passed, five existing platform-specific skips, no failures, across desktop Chromium and phone WebKit. Initial runs caught two errors in the new tests: the archive text needed its own label element, and setting a stopped session to running is not the same as resuming it. The latter case now sends the next prompt and waits for handoff.

## Manual verification

- Inspected working drafts in both Playwright projects. The first captures exposed a collapsed editor under a queued row with an attachment; removing the old half-frame cap kept the thumbnail, text, and action row visible together. The final dark captures for all seven states are in `.state/composer-task1/{desktop,phone}/`.
- Safari: `scripts/screenshots.py serve follow-ups`; run the printed relay command against this build. Run `xcrun simctl bootstatus "$UDID" -b`, `xcrun simctl ui "$UDID" appearance dark`, then `xcrun simctl openurl "$UDID" "http://127.0.0.1:<port>/#Wq7vN2kLx4a"` on `Ox` (`EFABDE2B-BFF9-47C8-9B5F-99B8AFC9C227`, iPhone 18 Pro, iOS 27.2). With the keyboard down, `axe tap -x 132 -y 649 --udid "$UDID" --tap-style physical`; `axe type 'Check the caller first.' --udid "$UDID"`. With the keyboard up, the two queued rows, draft, controls and strip remained visible. Inspected `xcrun simctl io "$UDID" screenshot .state/composer-task1/safari.png`. `axe tap -x 355 -y 359 --hold 0.8 --udid "$UDID" --tap-style physical` opened the three-item send menu without queuing the draft.
- `make run-dev` — serving at `http://127.0.0.1:54564`.

## Fixes

Send and Queue keep the message box focused; Playwright checks that clicking Send never blurs it. Only the split menu trigger announces a menu. The send menu highlights Queue on open, and Unarchive uses the shared filled button with a restore icon. Removed the stale CSS comment and extra blank line. Lint passed, Vitest passed 266 tests, and the composer and drafts Playwright specs passed all 34 cases across desktop and phone. Regenerated and inspected `archived.png` and `send-menu.png` in both `.state/composer-task1/` project folders.

## Task 2 — Meter: context and usage

The strip owns the readings on both platforms. It shows warnings without opening the picker and drops effort before the context percent as space runs out. The picker’s minute clock moves each pace tick and ages the usage update, not the last transcript event.

### Checks

- `cd cmd/ox/web && npm run lint` — passed, including TypeScript.
- `npx vitest run` — 267 passed in 27 files.
- `npx playwright test --workers=4` — initial full run: 200 passed, 22 platform skips, two desktop failures. The narrow-strip test drove the splitter faster than the browser laid out the strip; it now checks settled sidebar widths of 300 and 400 px. An unchanged command-completion case got `/skill-7 /CO` instead of `/CO` after a Tab completion. That command case passed unchanged on its one rerun: it is flaky, not fixed in this task. Open the failing trace with `npx playwright show-trace ../../../.state/composer-task2/command-completion-failure.zip` from `cmd/ox/web/`.

- Final `npx playwright test --workers=4` — 202 passed, 22 platform skips, no failures across desktop Chromium and phone WebKit.

### Manual verification

- Inspected the dark desktop popover and phone sheet from the Playwright cases, and the desktop popover in light mode against the `usage-model` scene. The fill, elapsed-time tick, reset text, and received time were distinct. Captures: `.state/composer-task2/{desktop,phone}/{meter,meter-open,meter-warning,strip-narrow}.png`.
- On the `Ox` iPhone (`UDID=EFABDE2B-BFF9-47C8-9B5F-99B8AFC9C227`): `scripts/screenshots.py serve usage-model`; build the current relay (`make build-web && go build -o /tmp/ox-composer-t2 ./cmd/ox`) and run it with the stand-in’s printed arguments. `xcrun simctl bootstatus "$UDID" -b`; `xcrun simctl ui "$UDID" appearance dark`; `xcrun simctl openurl "$UDID" 'http://127.0.0.1:<port>/#Wq7vN2kLx4a'`. `axe tap -x 350 -y 747 --udid "$UDID" --tap-style physical` opened **Session**. Inspected `xcrun simctl io "$UDID" screenshot .state/composer-task2/safari.png`: 34% context, token counts, both usage windows, ticks, and legend fit above Safari’s toolbar. Physical tap at `(364,452)` closed it and returned to the working composer. Stopped the relay and stand-in.

## Task 2 fixes

The warning and risk chip use the percentages shown: 84.6% context warns at 85%, and an 89.6% window gets a 90% chip. Unit tests cover both sides of each rounding boundary. Command completion now commits its edit and moves the caret before returning, so it cannot collapse the next selection; the Playwright case is unchanged.

Lint passed, all 267 Vitest tests passed, and command completion passed 20/20 repetitions on each Playwright project. The full Playwright suite passed (202 passed, 22 platform skips).

## Task 3 — Strip settings

The mode chip leads the strip. Model and effort share a searchable picker; the list groups choices by harness and scrolls separately from the effort segments. Both pickers use sheets on the phone.

### Checks (`cmd/ox/web`)

- `npm run lint` passed; `npx vitest run` passed 267 tests in 27 files.
- Initial `npx playwright test --workers=4 --retries=1`: 199 passed, 22 platform skips, two failed, one flaky. Both parked-session failures were a test selector matching High and XHigh; it now uses the exact accessible name.
- Desktop narrow-strip trace: `npx playwright show-trace ../../../.state/composer-task3/strip-narrow-desktop-failure.zip`. At the 300 px sidebar the trace shows `no-percent` throughout the assertion. With the named mode chip the intermediate state needs 349.7 px, but the strip has only 343.3 px there. The one passing retry could catch the previous fit. The test now waits for hidden effort and visible percent at the default 280 px sidebar (363.3 px available) before narrowing further. No product change, timeout or retry added. `npx playwright test controls.spec.ts --repeat-each=20 --grep 'a narrow chat drops the effort, then the percent, and restores them when it widens' --project=desktop --workers=4` — 20/20 passed.

- Final `npx playwright test --workers=4` — 202 passed, 22 platform skips across desktop Chromium and phone WebKit; no retries.

### Manual verification

- `npx playwright test controls.spec.ts --grep 'selects one catalog setting'` opened Model with ⌘⇧M in both projects. Inspected the dark desktop popover and phone sheet, and the light desktop strip with a long model name. Captures: `.state/composer-task3/{desktop,phone}/{strip,mode-list,model-picker}.png`.
- Safari on `Ox` (`UDID=EFABDE2B-BFF9-47C8-9B5F-99B8AFC9C227`): `scripts/screenshots.py serve usage-model`; run the current relay with the printed arguments. `xcrun simctl bootstatus "$UDID" -b`; `xcrun simctl ui "$UDID" appearance dark`; open the printed address with `#Wq7vN2kLx4a`. A physical tap at `(57,747)` opened modes; a tap on Manual changed the chip. With the message box focused, `axe key-combo --modifiers 227,225 --key 16 --udid "$UDID"` opened Model. Inspected `.state/composer-task3/safari.png`: search held the caret, the current model was checked, and effort remained above the keyboard. Stopped the relay and scene server.

## Task 3 fixes

The model picker has no shortcut. Playwright opens it with Tab then Return on desktop and a tap on phone. Desktop puts the model and its chevron beside the meter; the flexible margin after the mode chip is outside the widths `useStripFit` measures. Phone keeps the model beside the chip. The narrow-strip test lost only its comment. `Menu` accepts a custom class only in its popover form.

`npm run lint` passed. `npx vitest run` passed all 267 cases. `npx playwright test --workers=4 --retries=1` passed 202, with 22 platform skips and no retries needed. Regenerated and inspected `.state/composer-task3/{desktop,phone}/strip.png` with a 42% meter: desktop matches D8–D10; phone matches frame A, without a model chevron.

## Task 4 — Queue

Queued rows have two actions: edit and remove. The phone uses the message text as its edit button. A fourth row collapses the queue; ↑ from an empty box opens the last editor even when collapsed. Canceling that edit restores the collapsed view without stopping the turn.

### Checks (`cmd/ox/web`)

- `npm run lint` — passed Biome and TypeScript.
- `npx vitest run` — 268 passed in 27 files.
- `npx playwright test` — 202 passed, 22 platform skips across desktop Chromium and phone WebKit. No retries or failures.

### Manual verification

- Inspected the desktop editor and phone queue against D1, D21 and phone frame C. In light mode the row surfaces and actions remained distinct. The full suite produced `queue.png`, `queue-editing.png` and `queue-collapsed.png`; copies are under `.state/composer-task4/{desktop,phone}/`.
- Safari on `Ox`: `UDID=EFABDE2B-BFF9-47C8-9B5F-99B8AFC9C227`; `scripts/screenshots.py serve follow-ups`; `make build-web && go build -o /tmp/ox-queue ./cmd/ox`; run `/tmp/ox-queue` with the printed relay arguments. After `xcrun simctl bootstatus "$UDID" -b` and `xcrun simctl ui "$UDID" appearance dark`, open `http://127.0.0.1:<port>/#Wq7vN2kLx4a` with `xcrun simctl openurl`. `axe tap -x 140 -y 537 --udid "$UDID" --tap-style physical` opened the first row. With the keyboard up, Cancel and Save were reachable; saving changed the row and reopening it showed the saved text. Inspected `xcrun simctl io "$UDID" screenshot .state/composer-task4/safari.png`. Stopped the scene server and relay.
- `make run-dev` built the client but found an existing daemon on this checkout’s `.state/oxd.sock`. Left it alone; the Safari and browser checks used the newly built relay against the stand-in.

## Task 4 fixes

Cancel, Escape, and successful Save return focus to the message box after ↑, or to the row’s edit button after a click or tap. Both Playwright projects check the Escape and Save round trips. Vitest covers the empty box, text, images, a pending image read, an open command menu, each modifier, composition, and a different key. The shortcut rule was unchanged.

- `npm run lint` passed; `npx vitest run` passed 279 tests in 27 files.
- `npx playwright test`: 157 passed, 22 skipped, 45 failed. The focus case passed in both projects. The failing traces in `.state/composer-task4/first-run-traces/` show missing built assets (WebKit returned 404 for the main stylesheet). The `make run-dev` build overlapped Playwright’s relay build; the dev process then stopped at the existing daemon. All 45 passed on the single `npx playwright test --last-failed` rerun, with no concurrent build. Stopped without another full run.

## Task 4 polish

On the phone the queue edit borrows the box, not its draft storage. The row stays marked Editing, the bar names its number and offers Cancel, and the check button saves the existing `session/edit_follow_up` patch. Stored queue images, newly attached edit images, and the original draft’s images stay separate. The desktop still edits in place, with `+` at the left and Cancel and Save at the right. Both layouts show an image icon and count, match the header inset and row spacing, and size the collapsed tab to its label and the box overlap. Plan assumption 8 records the phone decision.

- `npm run lint` passed Biome and TypeScript. Moved a CSS selector after the check to clear its specificity warning; `npx biome check src/Composer.module.css` passed.
- `npx vitest run` passed 281 tests in 27 files, including queued content and edit placement on both layouts.
- Full `npx playwright test` passed once without retries: 202 passed, 22 platform skips. Both layouts exercised the queue edits; the phone restored the draft text and images after both Save and Cancel and sent only the saved changes.
- Regenerated and inspected all six queue screenshots under `.state/composer-task4/{desktop,phone}/`. Both collapsed tabs fit their labels. The desktop edit keeps `+` left and both actions right. Phone `queue-editing.png` shows the marked row, Cancel bar and Save check together.
- Safari: on `Ox` (`EFABDE2B-BFF9-47C8-9B5F-99B8AFC9C227`), served `follow-ups` with the rebuilt relay. Entered a draft, tapped row 1 with the keyboard up, appended “Twice.”, and saved with the check. The edited row and original draft appeared. Opened row 2, changed its text and tapped Cancel: the row was unchanged and the draft returned. Recorded `.state/composer-task4/safari-polish.mp4` and `.state/composer-task4/safari.png`. Stopped the relay and scene server before Playwright.
- After all checks, `make run-dev` rebuilt the client but exited: `another oxd is serving …/.state/oxd.sock`. Left the existing daemon untouched.

Spacing pass against D1, D21 and P10. Regenerated and inspected all six dark captures; checked the two editors in light mode as well. Measurements below use original screenshot pixels from the top left, end coordinates exclusive; desktop is 2×, phone 3×. Line boxes and baselines are rounded to the nearest pixel.

1. **Header:** in desktop `queue-editing.png`, the card interior starts at y=1234, the header line spans 1250–1280 (baseline 1274), and row 1 starts at 1296. Both clearances are 16 pixels, as is the row gap (1452–1468). The header and row start at x=964. On phone the corresponding edges are y=1339, 1363–1417 (baseline 1407), 1441; both clearances and the row gap (1579–1603) are 24 pixels. Both left edges are x=111. All three gaps use `--space-4`.
2. **Collapsed phone tab:** the visible interior is y=1771–1873, stopping at the box rather than the tucked card bottom. The header line is y=1795–1849 (baseline 1839), with 24 pixels above and below. The actual clock and label ink spans y=1803–1843.
3. **Desktop editor:** the row alone draws a border, at x=964 and y=1296. Text, plus and the next row's number share the content origin x=982. The first illuminated pixels are x=983, 982 and 982 respectively (the R has a side bearing). The R ends at its baseline y=1336, the plus crosses y=1406, and the number baseline is y=1511.
4. **Phone edit status:** no third card. From row 2’s bottom at y=1741 to the box at 1873, Cancel spans y=1765–1849: 24 pixels on both sides, midpoint 1807. The status and Cancel baselines are y=1824 and 1826 (different type sizes). Cancel and the rows’ remove targets both end at x=1080, 15 pixels inside the row's right edge (1095).

- `npm run lint` exited 0. Reduced a selector’s specificity to clear its warnings; `npx biome check src/Composer.module.css` then passed without warnings. No tests or behavior changed.
- `npx vitest run`: 281 passed (27 files). Full `npx playwright test`: 202 passed, 22 platform skips, no failures or retries. Each required check ran once, serially, without a concurrent build or server.
- In Safari on `Ox` (EFABDE2B-BFF9-47C8-9B5F-99B8AFC9C227), tapped row 1 and inspected the focused edit with the software keyboard visible. The row list scrolls in the remaining space; the status, Cancel, editor and check action stay visible above the keyboard. Saved `.state/composer-task4/safari-spacing.png`. Stopped the scene and relay. The subsequent `make run-dev` build succeeded, but startup exited on the existing `oxd.sock`; no new server was left running.

## Task 5 — Request cards and permissions

A waiting permission or question replaces the box, not the queue or strip. Answering the last request, canceling it remotely, or stopping the turn returns the editor. Text and images stay in the draft store. Only Deny takes a reply; even a space disables Allow. Permission shortcuts are local to the focused card, ignore modified and repeated keydowns, and never act in its textarea. The phone suspends queue editing while the request occupies its editor.

### Checks (`cmd/ox/web`)

- `npm run lint` ran once. Biome passed; TypeScript caught a missing return for an unbound digit. Made the `undefined` result explicit. `npx biome check src/approval.ts` and `npx tsc` then passed; the wrapper was not run twice.
- `npx vitest run` — 284 passed in 27 files. Full `npx playwright test` — 202 passed, 22 platform skips. Each suite ran once, serially, with no retries, other build, or dev server.

### Visual verification

Compared D22 and phone E with `.state/composer-task5/{desktop,phone}/{permission,permission-reply}.png`. Inspected the same field and buttons in light mode. Measurements below use the dark captures and bounding rectangles from the same scene before and after Allow; screenshot coordinates are from the top left, end exclusive.

- **Desktop (2×):** the card interior spans y=1362–1710; its title row begins at 1378 and its controls end at 1694. All four insets are 16 screenshot pixels (8 CSS px). Title, summary, command, reply and hint share the same left edge (469.5 CSS px); the reply rule paints from x=940 to 2504. Allow ends at the same x and y as the box's Stop target. The reply is 782 × 32.2 CSS px; the normal one-line message field is 782 × 30.2.
- **Phone (3×):** interior x=51–1155, y=1359–2163; content x=75–1131, y=1383–2139. All four insets are 24 pixels (8 CSS px). Heading, summary, command, reply and both options start at x=75. Reply, Allow and Deny each span 1056 × 132 pixels (352 × 44 CSS px), with 24 pixels between controls. The normal message field is 352 × 35.8 CSS px. Deny and the box's Stop target have the same bottom-right corner, (377, 713) CSS px.
- **Safari:** `scripts/screenshots.py serve permissions-approval`; `make build-web && go build -o /tmp/ox-c5 ./cmd/ox`; run that relay with the stand-in's printed arguments. `U=EFABDE2B-BFF9-47C8-9B5F-99B8AFC9C227`; `xcrun simctl bootstatus "$U" -b`; `xcrun simctl ui "$U" appearance dark`; open the relay's `/#Fj2tY5cMk8p` with `xcrun simctl openurl`. `axe tap -x 135 -y 585 --udid "$U" --tap-style physical`; `axe type 'Use local Redis instead.' --udid "$U"`. Inspected `safari-down.png` and `safari-up.png` under `.state/composer-task5/`: with the software keyboard open, the typed reply, dimmed Allow, Deny and strip remained visible. Stopped the scene and relay.
- After the checks, `make run-dev` built but exited on the existing `.state/oxd.sock`. Left the existing daemon untouched. No server started by this task remains running.

## Task 5 fixes

Replacing the focused box or permission card transfers focus; a surviving control keeps it. Both Playwright projects reproduce the Model search sequence: cancel the front request remotely, type `1`, and `5.1` remains in the focused search with **zero** approvals sent. Canceling the last request also leaves search focused. When a permission replaces the focused message box, the card still takes focus. Remove works on both layouts while a request waits; only phone editing needs the occupied box. The queue hook makes that distinction. Both projects remove a queued row without dismissing the permission.

Shell permissions now ask **Run a command?**, as in D22 and E; other tools and unsupported requests keep their own headings. The command and its supplied description share one scrolling panel. Question controls did not change.

### Measurements

Regenerated and inspected `.state/composer-task5/{desktop,phone}/{permission,permission-reply}.png` with a **420/1000 (42%)** meter. The table compares D22 and phone E to the captures in **CSS px**, using the outer card edge as the origin. Empty and typed states have identical rectangles. Desktop captures are 2×, phone 3×; drawing PNGs are 1×.

| Feature | D22 → desktop | E → phone |
| --- | --- | --- |
| Outer card; content width | 340 × 185 → 800 × 205.8; 312 → 771 | 300 × 254 → 370 × 290; 272 → 341 |
| F3: header left / top inset | 14 / 12 → **15 / 15** | 14 / 14 → **15 / 15** |
| F4: button bottom to hint line | 6 → **6** (button bottom y=822, hint y=828) | No hint in either |
| F5: shield / title x; shield size; count end inset | 14 / 40 → **15 / 41**; **18**; **14** | 14 / 42 → **15 / 43**; **20**; **14** |
| F6: panel padding (inline / block); radius; gaps above and below | **8 / 6; 6; 6 / 6** in both | **10 / 8; 8; 8 / 8** in both |
| F7: reply border; horizontal padding; radius; height | **2; 8; 7** in both; 42 → **32.8** (one line) | **2; 12; 12; 44** in both |
| F8: field-to-action / action-to-action gap; button radius; outline | **8 / 6; 8; 2** in both | **10 / 8; 12; 2** in both |
| F8: button sizes and shortcuts | Deny ~72 × 26 → 79.9 × 26, Allow ~80 × 26 → 81.3 × 26; both badges **17 × 18**, 1 px sides and 2 px bottom | All three controls 272 × 44 → **341 × 44**; no badges |

The 15 px leading/top inset matches the live box's text on both layouts (1 px border + 8 px box padding + 6 px editor padding). Unlike the illustrative rectangles, the card occupies the application's box width. The live panel is taller (60/76 px versus 33/40) because it displays a description and a two-line command. Pixel cross-check in both reply states: on desktop the contrasting panel paints at y=1378–1498 and the reply begins at 1510 (12 image px later); on phone the reply, Allow and Deny paint at y=1677–1809, 1839–1971 and 1995–2127 (30 and 24 image px apart; ends exclusive). The focus outline and dimmed Allow change paint, not dimensions.

### Checks

From `cmd/ox/web`, once each, serially, without retries or another build/dev server: `npm run lint` passed (Biome and TypeScript); `npx vitest run` passed **284** tests in 27 files; full `npx playwright test` passed **204**, with **22 platform skips**. No failures or reruns. Stopped the pre-existing checkout dev relay on port 54564 before these checks; the daemon was left alone.

Inspected the typed card in light mode in both projects. On Simulator `Ox`, `xcrun simctl openurl EFABDE2B-BFF9-47C8-9B5F-99B8AFC9C227 '<scene-url>/#a'` showed both requests, the panel, field, buttons and 42% strip together in Safari (`.state/composer-task5/fixes-safari.png`). Stopped the stand-in and measurement relay. After checks, `make run-dev` exited on the existing `.state/oxd.sock`; no new server remains running.

## Task 6 — Question card

Questions use the permission card's shell, field and action styles, and focus rule. Each step identifies answered and unanswered siblings. Digits toggle multiple choices or advance a single choice, but never submit the last step. The next available digit focuses Other; typing there selects it and accepts digits as text. Back keeps the answers; Decline stays separate from navigation.

### Visual verification

Compared D23 and frame G with `.state/composer-task6/{desktop,phone}/{question,question-single}.png`. Both show the 42% meter and a selected choice. Also inspected the multi-select card in light mode. Measurements are CSS px (desktop capture 2×; phone 3×), from the same three-question scene:

| Feature | Desktop | Phone |
| --- | --- | --- |
| Multi-select card; single-choice card | 800 × 240.8; 800 × 251.8 | 370 × 318; 370 × 323 |
| Header left / top inset, wire → app | 14 / 12 → **15 / 15** | 14 / 14 → **15 / 15** |
| Shared x of step header, option rows and Other field | **475.5**, width 771 | **31**, width 341 |
| Checkbox/radio x and size; label and Other text x | **483.5**, 14 × 14; **505.5** | **43**, 20 × 20; **75** |
| Plain row / Other field / button height | 32 / 32.8 / 26 | **44 / 44 / 44** |

The right inset is 14 and the bottom inset 13 on both, matching task 5. The markers center on the **first** line even with descriptions and code below: on the multi-select scene, the first line and checkbox centers are y=692.2 on desktop and y=497.5 on phone (within 0.02 px). Other's selector has its own 44 × 44 phone target. Compared with G's 36 px text field inside a 44 px row, the live field itself is 44 px high. The field-to-button gap is 8 on desktop, 10 on phone. Desktop digit badges are 17 × 18; phone rows have no badges, as in G.

**Safari:** Serve the question test's `scene.json` with `scripts/screenshots.py serve <scene>`, run `make build-web && go build -o /tmp/ox-c6 ./cmd/ox`, and use that relay with the printed socket/config arguments. On `Ox` (`U=EFABDE2B-BFF9-47C8-9B5F-99B8AFC9C227`), run `xcrun simctl bootstatus "$U" -b`, `xcrun simctl ui "$U" appearance dark`, then `xcrun simctl openurl "$U" 'http://127.0.0.1:<port>/#a'`. Selected SQLite and tapped Next. With the keyboard down, all three checkboxes, Other, navigation and the strip fit. Tapped Cache and Search, then Other at `(134,631)` with `axe tap --tap-style physical`; `axe type 'Metrics'` checked Other without clearing the other choices. With the keyboard up, the list scrolled while the header, text field, buttons and strip stayed above it. Tapping Next at `(286,354)` advanced to Name and dismissed the keyboard. Inspected `.state/composer-task6/safari-{down,up}.png`. Stopped the relay and stand-in before running the checks.

### Checks

From `cmd/ox/web`, serially, once each with no other checkout build or dev server: `npm run lint` passed (Biome and TypeScript); `npx vitest run` passed **284 tests in 27 files**; full `npx playwright test` passed **204**, with **22 platform skips**, no failures and no retries. Logs are under `.state/composer-task6/`. Afterward, `make run-dev` built successfully but exited because another `oxd` already serves this checkout’s `.state/oxd.sock`. Left that daemon alone; no server started for task 6 remains running.

## Task 6 fixes

Digits that stay on the current question focus the chosen checkbox or radio. Return now advances or submits that choice, never a previously focused Decline or Back. Return still activates a deliberately focused button. Its repeated keydowns are consumed before either the question action or native button activation. The navigation case revisits an answered final page with a held Return, then starts a digit on Decline and checks the complete allow payload. Clearing Other deselects it; unchecking it or choosing another radio clears its text. The draft test checks that adding and removing Other preserves all selected named extras in the response. The permission branch is unchanged.

### Measurements

Measured the rendered rectangles in desktop Chromium (2×) and phone WebKit (3×). Dimensions below are CSS px; x is measured from the card’s outer left edge. Regenerated and inspected `question.png` and `question-single.png` in both `.state/composer-task6/{desktop,phone}/` folders, and checked both layouts in light mode.

| Feature | D23 → desktop | Frame G → phone |
| --- | --- | --- |
| Header to prompt / prompt to options / Other row to buttons | **8 / 2 / 6** in both | **10 / 4 / 8** in both |
| Title / prompt / choice / secondary type; prompt line height | **13 / 12 / 12 / 12; 16.19** in both | **14 / 14 / 14 / 11; 18.89** in both |
| Marker x, size; gap to label; label x | 18, 16; 8; 42 → **19, 16; 8; 43** | 14, 22; 10; 46 → **15, 22; 10; 47** |
| Other field x, width × height; right inset; text x | 42, 255.38 × 22.19; 42.62; 50 → **43, 714 × 22; 43; 51** | 46, 240 × 36; 14; 60 → **47, 309 × 36; 14; 61** |
| Gap before Other / row height / outlined field to buttons | 0 / 28.19 / 9 → **0 / 28 / 9** | 0 / 44 / 11.5 → **0 / 44 / 12** |
| Back / Next size; gap | 50.91 × 24.19 / 72.53 × 25.84; 6 → **49.75 × 26 / 84.80 × 26; 6** | 98.67 × 44 / 165.33 × 44; 8 → **92.30 × 44 / 156.58 × 44; 8** |

The 1 px leading difference is the shared shell inset: 15 px rather than 14. The label and Other outline share a column on both steps. The first described desktop row, its 16 px radio and its 17 × 18 keycap all center at y=87.47 relative to the card; the badge ends 18 px from the right edge. On phone, every row starts with a divider, including Other. Its two touch areas are each 44 px high. The 2 px border and 7 / 12 px field radii match both drawings. Next reserves Submit’s width; the additional quiet Decline keeps its own target. Multi / single card sizes are **800 × 228.19 / 229.13** on desktop and **370 × 308.89 / 277.47** on phone.

On the `Ox` Simulator, opened the suite’s relay in Safari, picked SQLite, tapped Next, and typed `Metrics` in Extras’ Other field. The selected Other, text and all three buttons stayed above the keyboard (`.state/composer-task6/fixes-safari-up.png`). Stopped the scene and relay before the test rerun.

### Checks

- `npm run lint` passed Biome and TypeScript. Removed two descending-specificity warnings; `npx biome check src/ApprovalCard.module.css` then passed without warnings.
- `npx vitest run`: **284 passed** in 27 files.
- Full `npx playwright test`: **203 passed, 22 platform skips, one failure**. The phone navigation test’s new page-wide Back locator matched the navigation header and the question form. Scoped the locator to the form. First-run trace: `.state/composer-task6/fixes-question-phone.zip`. The single `npx playwright test --last-failed` rerun passed the corrected phone case (1/1). Stopped there; no second full run. No automatic retries or concurrent build/dev server.

## Restyle

Tasks 1–6 keep their behavior. The visual reference is the app at `922411ce`, not the wireframe.

| Surface | Style used |
| --- | --- |
| Message, working, starting, archived | The original composer’s surface, radius, shadow, text metrics and send disc. The action cluster uses `IconButton`; Unarchive uses the prominent `Button`. The stop square uses the shared neutral fill. |
| Queue and editor | Sidebar section headings and plain list rows, with the original editor’s unoutlined text area. Numbers and image counts are secondary labels. Edit, Remove, Cancel and Save use shared buttons, without row borders or a backing card. |
| Permission and question | The message box itself, not a card stacked on another box. Headings follow Settings; commands and previews use the transcript’s monospace callout. The reply and Other fields use the composer’s plain text-entry treatment. Options are native controls in plain rows; actions use the normal and prominent `Button` variants. Shortcuts are text, as in `Menu` details. |
| Strip and meter | The original status row’s quiet controls, harness icon, label weights and context ring. Mode and model now use `Button`. The open meter uses Settings section headings and secondary labels; spacing separates readings, not rules. |
| Menus and pickers | The sidebar’s `Menu` rows and `Popover` surface. Model search and highlighting follow the base model picker. Effort uses the header’s `SegmentedControl` track with text labels. The phone sheet follows the bottom confirmation dialog’s surface, corners and backdrop, with an `IconButton` to close. |

**Tokens.** `tokens.css` went from 168 distinct names to 130 (221 → 156 declarations counting phone overrides). The base had 136 names / 167 declarations. Of the redesign’s 59 declarations on names absent from the base, only two layout calculations are needed:

- `--visible-height`: the visual viewport’s height after Safari’s top and bottom insets; the editor, reply and sheet need this to cap their height when the keyboard opens.
- `--safe-bottom`: the home indicator’s bottom inset only while the software keyboard is absent; shared by the phone session and the sheet.

Neither is a visual scale. All colors, sizes, spacing, radii and shadows use the base scales. The existing transcript inset names now derive both edges from the box margin, border and padding. Eight base names no longer have consumers: the two panel/control fills, approval fill, three slider values and two pace colors.

**Alignment.** Measured rendered bounds while taking the captures, in CSS pixels from the left of the viewport:

| Layout | Box edges | Message, controls, queue row and request contents | Left / right inset | Leading plus ink |
| --- | --- | --- | --- | --- |
| Desktop Chromium, 1440 × 900 | 460.5–1260.5 | 477.5–1243.5 | 17 / 17 | 477.5 |
| Phone WebKit, 402 × 778 | 16–386 | 33–369 | 17 / 17 | 33 |

The queue heading, strip trigger, title, reply and first choice start at that same content edge. The 17 px consists of the box’s 1 px border and 16 px padding; it is not a new spacing token.

**Evidence.** `.state/composer-restyle/{dark,light}/{desktop,phone}/` contains the 20 named states in each combination (80 captures). `reference/` contains 24 captures from a build of `922411ce`: sidebar menu, settings, original composer and transcript, model picker, request and file viewer. Inspected every state beside its reference; `comparisons/` holds the pairs, `measurements.jsonl` the recorded bounds. Safari on `Ox` showed the two queue rows, editable draft, action cluster and strip with the keyboard down and up. With the reply focused and filled, Allow was disabled and Deny remained reachable above the keyboard. See `safari/`.

**Checks.** From `cmd/ox/web`, serially, once each, with no concurrent build or dev server: `npm run lint` passed (Biome and TypeScript); `npx vitest run` passed all 284 tests in 27 files; `npx playwright test` passed 204, with 22 platform skips and zero retries. Logs are under `.state/composer-restyle/`. `make run-dev` served the rebuilt app at `http://127.0.0.1:51319` and was stopped before the checks. The reference and screenshot servers were stopped. No test files changed.

## Restyle fixes — tasks 1–6

The queue again sits on a single card tucked under the box (D1, D21 and P10). Its collapsed control is a tab, not an empty full-width card. The user delegated the remaining choices: preserve the transcript's reading edges, show a filled reply field on the phone, and give tabular queue numbers a shared column. The queue's CSS grid measures all its numbers, including the hidden number underneath a desktop editor. No row has its own border. No token values, protocol, or draft/queue rules changed.

### What the captures changed

[The original capture audit](2026-12-10-006-composer-redesign-visual-audit.md) records the before positions. Final measurements below are CSS pixels from the viewport's top left: desktop Chromium 1440×900, phone WebKit 402×778, except the 320-wide strip. Full frames in `.state/composer-restyle-fix/{dark,light}/{desktop,phone}/` are saved at CSS scale; `mode-list`, `meter-open`, `send-menu`, `starting` and `working-typed` are detail crops from (440,510) desktop and (0,350) phone. `before.jsonl`, `final.jsonl`, and `extras.jsonl` record the viewport geometry, not crop-relative coordinates.

| Finding | Observed correction |
| --- | --- |
| No queue surface; number drift | The full desktop card is x468.5–1252.5, y671.8–789.8, under the box beginning at y771.8. Phone: x24–378, y496.2–641.2, front starts at 623.2. Both have an 18 overlap and equal 8 side reveals. A twelve-row queue collapses to x468.5–596.3 / x24–166.7. The restored clock, numbers and editor start at the box's reading edge, 477.5 / 33. Two row labels formerly at 489.08 and 490.75 (45.73 and 47.83 phone) now start at 491.06 / 48.22 respectively. All twelve expanded labels start at 498.63 / 57.44, including rows 10–12. |
| Misaligned queue X, small Cancel and Unarchive | Phone remove target x333–377, y527.2–571.2; the X strokes end at x369, not 351. Cancel ends at x369, spans y571.2–615.2 and clears the box by 8. Unarchive spans y709–753 rather than 725–757. Both targets are 44 high. |
| Uneven box insets; faded Starting status | The working thumbnail starts at (477.5,728.8) desktop / (33,580.2) phone. Its left/top and the queue disc's right/bottom are all 17 inside the box, instead of 13 above versus 17/20 below. Starting's label and spinner stay legible beside disabled editing controls in both themes (spinner targets x1215.5–1247.5 / x332–376). |
| Missing request glyphs, indistinct reply, cyan selection | The shield/question glyph begins at x477.5 / 33. The phone reply is a visible field at x33–369, y561–605, sharing its edges with Allow and Deny. iOS uses the app's accent for the selected box or radio; the native input still receives focus. The first corrected desktop capture made 13-wide checkboxes at x477.5–490.5 look circular: retained native desktop painting instead. |
| Markers aligned to descriptions; indented Decline | The SQLite marker now centers at y695, first line 695 and shortcut 694.5 (was 711.5); on phone, marker and line both 512.5 (was 532.75). Single-line choices remain centered. Decline's label starts at 477.5 / 33 instead of 489.5 / 45, without taking width or height out of the hit area. |
| Popovers and sheet contents misaligned | Desktop meter ends at x1243.5, model at x1195.42, split send menu at x1243.5: each on the trigger's right edge. Point menus still flip about the pointer. Mode starts at x477.5 and its heading has no browser margins (panel top y727, title ink about 740). Phone sheets have a centered 32×4 grabber and close target x358–402; its ink ends near x386. Model search/options and mode options are 44 high, effort inputs already 44. At 320 wide the meter occupies x243–287, not x273–287; only its ring is small. |

### Safari

On `Ox` (EFABDE2B-BFF9-47C8-9B5F-99B8AFC9C227), tapped queue row 1, edited its text with the keyboard up, then focused and typed a permission reply. Opened the captures under `.state/composer-restyle-fix/safari/` (1206×2622 **physical** px, 3×). In `edit-up.png` the backing card starts around x72, its header and status at x99, and the action edge is x1107; both rows, Cancel, Save and strip remain above the keyboard. The first `permission-up.png` clipped the lower half of the short command around physical y645. Restoring the original symmetric vertical request padding and sizing the title glyph with its text fixed this. `permission-final.png` shows the entire command above the field (field top around physical y687), typed “Local Redis.”, disabled Allow, enabled Deny, and strip above the keyboard. The fixture and relay were stopped before the suites.

### Checks

Installed the lockfile's packages with `npm ci`. `npm run lint` ran once and stopped on two unassociated-label diagnostics, one formatting error and four selector-order warnings. Added explicit input associations and corrected the formatting and selector order. `npx biome check .` then passed; TypeScript caught an unknown `right` on the union of a point and rectangle. Narrowed it to `DOMRect`; `npx biome check src/Popover.tsx` and `npx tsc` passed. `npx vitest run` passed all **285 tests in 27 files**. Full `npx playwright test` passed **204**, with **22 platform skips** and no failures in 59.9 s. Each test suite ran once, serially, with no retries or overlapping build/dev server. Afterward `make run-dev` served `http://127.0.0.1:64082` and was stopped for handoff. Opened the composer crops from all 106 suite PNGs as well as the dedicated dark/light and Simulator captures.

**Handoff findings:** On the phone the separate selector for Other occupied x33–50 and y617–653; final review fixed it below. In `working-attachments.png` the existing invalid-file alert starts at x16 while attached tiles start at x33 (desktop 460.5 / 477.5); task 8 replaces that alert with in-box rejection tiles. No task 7–9 changes were made here.

## Final restyle review

Two medium findings fixed. [Scoped review](../reviews/2026-12-10-021-composer-restyle.md) records the reproduction, fix, and evidence for each.

- **Phone Other:** WebKit at 402×778: selector x17–61 and text input x61–369, both y613–657. The 44×44 and 308×44 targets meet without overlapping. Named and Other markers stay at x33, with labels and input at x61. Safari physical taps on `Ox` at (18,615) and (60,651) toggled only the selector; (62,633) opened the keyboard. Typing `Metrics` selected Other and left Submit available.
- **Desktop Model:** in an unchanged 1440×900 viewport, a live 94% usage warning widened the meter 44.08→118.42. Both the model button and the open picker now move their trailing edge 1195.42→1121.08→1195.42 as the warning arrives and clears, with search focused. Previously only the button moved.
- **Evidence:** `.state/restyle-review/` contains `before.json`, `after.json`, `phone-other-{light,dark}.png`, `model-warning-{light,dark}.png`, `safari-extras.png`, `safari-typed.png`, and check logs. Inspected only the targeted captures; no repeat gallery sweep.
- **Final checks:** from `cmd/ox/web`, once each, serially: `npm run lint` passed (Biome and TypeScript); `npx vitest run` passed 284 tests in 27 files (the unused JavaScript element-position calculation and its test are gone); full `npx playwright test --retries=0` passed 204 with 22 platform skips in 54.3 s. No retries, reruns, or overlapping relay build.

## Task 7 — Commands and skills

The `/` button opens the unfiltered list without modifying the draft. A pick goes ahead of existing arguments; picking from a typed slash query replaces the query. Commands and Skills have separate headings and icons. Only matching name text is bold; descriptions and skill hints are dim. The native textarea owns text, selection, composition and undo. Its scroll-synchronized sizing mirror paints the icon and fill of a recognized leading name, including a skill in a restored draft. No guide, image-attachment, or protocol changes.

### Targeted checks

- `.state/composer-task7/` contains dark and light desktop and phone `*-commands.png` and `*-token.png`, `measurements.json`, the scene, and `capture.mjs`. Reproduce with `scripts/screenshots.py serve "$PWD/.state/composer-task7/scene.json"`, build and start this checkout’s relay with the printed arguments, then run `node .state/composer-task7/capture.mjs http://127.0.0.1:<port>`. The evidence relay was `http://127.0.0.1:54517`, stopped before the suites.
- The first panel ran from x=0 across the viewport. Anchoring both horizontal edges to the box puts it at x=460.5–1260.5 on desktop and x=16–386 on phone, 4 CSS px above the box. Menu heading, icon slot and editor share reading edges at x=477.5 and x=33. The `/` target is 32×32 and 44×44 respectively. Name and dim description align on the baseline. The chip begins at the reading edge, with the terminal or sparkles ahead of the native text. A long hint cannot take the entire row and hide the description.
- Both browser engines: composing Return left `/ea` untouched; Backspace changed `/compact` to `/compac`; select-all covered the entire draft. The textarea and mirror both scrolled to 1479 CSS px on desktop and 2092 on phone for a 100-line draft. The native edit history includes the insertion; the browser controls how recent edits are grouped.
- Safari on `Ox` (`EFABDE2B-BFF9-47C8-9B5F-99B8AFC9C227`): open the scene’s `/#composer`. From the keyboard-down capture, physical tap `(90,687)` opened the list and keyboard. `axe type '/ea'` kept both headings and matching rows visible between header and box. Tap `(125,239)` chose the skill; typing `notes.md` left the caret after `/code-cleanup notes.md`. `(362,510)` dismissed the keyboard; the chip also survived reload in light mode. See `safari-{down,up-list,up-filter,up-token,down-token}.png`.

### Automated checks (`cmd/ox/web`)

- `npm run lint` stopped on a non-native group. Switched to `fieldset`; `npx biome check .` passed. `npx tsc` caught an implicit fallthrough for an unknown name. Made the `undefined` return explicit; `npx biome check src/commands.ts && npx tsc` passed.
- `npx vitest run`: **285 passed, 27 files**. Full `npx playwright test --retries=0`: **203 passed, 22 skipped, 1 failed**. Each suite ran once, serially, without a dev server or competing build.
- The failing phone assertion required one Undo to restore `notes.md` after several consecutive native edits. A bare WebKit textarea undid earlier rapid edits even when the prefix was typed directly, without Ox. The test now starts the pick with a restored draft: Undo removes the prefix without assuming how prior typing was grouped. `npx biome check tests/controls.spec.ts src/useCommandMenu.ts` passed; single `npx playwright test --last-failed --retries=0`: **1 passed**. No second full run or further retries. Original trace: `.state/composer-task7/phone-undo-failure.zip`; run `npx playwright show-trace ../../../.state/composer-task7/phone-undo-failure.zip`.

## Task 7 fixes

- **F1:** The command menu consumes repeated Return keydowns from a completion, even after the list closes. A fresh Return resets the guard and follows the layout's normal send or newline behavior. Existing completion tests hold Return through multiple repeats, release it, and exercise both Shift+Return and ordinary Return; the Ur case checks that only the fresh desktop Return sends.
- **F2:** Opening the menu against an empty editor starts a query that survives ordinary token edits without a leading slash. A selection replaces the entire query. Opening against a nonempty draft still prepends a command and keeps the arguments. Both layouts now exercise the slash-button query and the restored-draft prefix/Undo path in the existing completion case.
- **F3:** The editor owns the stacking context and puts the native textarea above the mirror. Its transparent background exposes the icon and chip fill without tinting the native text or selection; wrapping, sizing and scrolling are unchanged.

### Targeted verification

`.state/composer-task7/fix/verify.mjs` drove the corrected relay against the task 7 scene on desktop Chromium and phone WebKit. The scene has three names containing `ea` (including `release-notes`); the Playwright fixture has two. The first manual probe had the fixture's count instead of the scene's, corrected before running the complete probe. Both themes then verified the slashless query, replacement and existing-draft prefix. Native selection of characters 2–9 in `/code-cleanup notes.md` visibly highlights the same text in both themes; Backspace produced `/canup notes.md`. The opaque chip-fill probes leave the letters and highlight visible. A 70-line draft scrolled textarea and mirror together to 914/914 CSS px (desktop) and 1355/1355 (phone). Repeated Return kept `/clear ` untouched; fresh Return sent exactly that text on desktop and inserted a newline on phone. Evidence: `verify.log`, `*-button-query.png`, `*-selection.png`, `*-opaque-probe.png` in the fix directory; inspected all of these captures.

On the shared `Ox` Simulator (`EFABDE2B-BFF9-47C8-9B5F-99B8AFC9C227`), the corrected relay served a fresh parked session at `http://127.0.0.1:61131/#composer`. In dark-mode Safari, physical tap `(90,687)` opened the list and software keyboard; `axe type 'ea'` filtered it without a slash. Tap `(125,239)` picked code-cleanup; `axe type 'notes.md'` left the caret after `/code-cleanup notes.md`, chip and arguments aligned and the controls above the keyboard. Inspected `safari-query.png` and `safari-token.png` (scaled `*-view.png` copies). Stopped both scene and relay before the checks. No task 8 or 9 changes.

### Checks

Once each, serially with no checkout dev server or other build: `make lint-web` passed (Biome and TypeScript); `npx vitest run` passed **285 tests in 27 files**; `npx playwright test --retries=0` passed **204**, with **22 platform skips** in 1.0 min (7 workers, no failures or retries). All eight command-completion project cases passed. Logs: `.state/composer-task7/fix/{lint,vitest,playwright}.log`.

## Task 8 — Images

Picker, paste and drop judge files in order by byte signature and remaining space. An unreadable, unsupported or over-budget file leaves a named, dismissible tile without consuming space. Only accepted images are persisted or sent. Rejected files never become pending prompts; their tiles disappear on send or reload. A refused send can still restore valid images. Both queued editors use the same strip and viewer. When adding to a queued row, Ox counts the retained images using the existing cacheable image route, since their IDs carry no sizes. The server, request format and guides are unchanged.

### Targeted verification

- Reproduce: `scripts/screenshots.py serve "$PWD/.state/composer-task8/scene.json"`; `make build-web && go build -o .state/composer-task8/ox ./cmd/ox`; run the printed relay command with that binary. Save `/images/safari/example` to `.state/composer-task8/sample.png`; `node .state/composer-task8/capture.mjs http://127.0.0.1:<port>`. Inspected dark and light Chromium and phone WebKit. The first desktop probe found that closing the native dialog and immediately reopening by keyboard could lose the second activation. Image close now releases the dialog and clears its open state in the same event. Both browsers passed click, close, immediate keyboard reopen, Escape, and dismissal.
- The rejection-only tile now starts at the text and attachment edge, x=477.5 on desktop / x=33 on phone, not x=460.5 / x=16. In the mixed dark capture the thumbnail and warning tile tops both sit at y=728.8 / y=592.2. Preview and remove have separate 44×44 phone targets. See `.state/composer-task8/{desktop,phone}-{dark,light}-{images,rejected,drop,preview}.png` and `measurements.json` (CSS px).
- Safari on `Ox` (`EFABDE2B-BFF9-47C8-9B5F-99B8AFC9C227`): open `/#safari` with `xcrun simctl openurl`; `axe tap --tap-style physical` at (130,591) edits the queued row. Tapping the settled thumbnail at (55,283) with the keyboard up opened the full-screen viewer; its close at (364,96) returned to the editor with the image and text intact. Inspected `safari-preview.png` (dark), `safari-light-edit.png`, `safari-light-preview.png` and `safari-closed.png`. The fixture and relay were stopped before the suites.

### Checks

From `cmd/ox/web`, once each, serially without a checkout dev server: `npm run lint` passed (Biome and TypeScript); `npx vitest run` passed 285 tests in 27 files; full `npx playwright test --retries=0` passed 206, with 22 platform skips in 1.1 min. No failures or retries. Logs: `.state/composer-task8/{lint,vitest,playwright}.log`.

### Task 8 review fixes

The strip now renders one ordered list of accepted images and rejections. Only accepted items become image keys or prompt bytes. The queue editor owns its pending batches and immutable retained-ID sizes for the life of that edit: one batch reads at a time, stale work is discarded, and Save uses the current retained IDs and local additions. Removing an image frees its bytes immediately. Repeated Escape keydowns cannot interrupt a turn or cancel an editor after dismissing a preview; preview file drags and drops never reach the underlying box.

Verified the five original failures in the isolated scene. See `.state/composer-task8/fix/check.json` and the before/after table in `.agents/reviews/2026-12-10-023-composer-redesign-task8.md`. Reviewed the dark/light strip crops at both widths. The fixes do not change phone layout, the protocol, or the guide’s existing 10 MiB rule. The attachment guide refresh remains task 9.

**Final checks**, once each in sequence from `cmd/ox/web`, without a dev server: `npm run lint` passed; `npx vitest run` passed **285 tests in 27 files**; `npx playwright test --retries=0` passed **210**, with **22 platform skips** in 1.1 min. No failures, retries or reruns. Logs: `.state/composer-task8/fix/{lint,vitest,playwright}.log`. `git diff --cached --check` passed.

## Task 9 — Guides and final captures

Updated the user guides and README index to match the shipped controls, including default queueing, phone queue editing, request keys, model access without a shortcut, and the context/usage meter. Guide pictures use the actual desktop and phone states in light and dark where the layout differs. Removed the approved handoff brief and its companion directory after comparing the final implementation to their drawings. No runtime change.

- **Guide captures:** `make screenshots` produced all ten named task-9 scenes plus the opened meter on both platforms in both schemes. All guide images were generated. The full run exited 2: `parity-composer-error` tried to click Send while working; `parity-file-preview` looked for a nonexistent `internal` folder; `parity-attachments` saw `webshot.mjs exited with status -9` on both platforms. The first two scene definitions are corrected but not recaptured. A bounded-heap desktop diagnostic captured all three attachments in both themes; the original kill is unexplained, and the phone attachment scene was not rerun. No full green screenshot gate claimed. See `.state/composer-task9/{screenshots,attachment-diagnostic,context-menu-scenes}.log`.
- **One driver correction:** the synthetic context-menu event opened at (0,0). A right-click on the target places the phone send menu at (88,568), adjoining the queue button. Both sidebar menu scenes passed with that action at both widths and themes. `node --check scripts/webshot.mjs`, `make format-docs`, and `dprint check` passed. No repeat of task 8's full app suites.
- **Safari on Ox:** `.state/composer-task9/safari.py` serves the combined guide fixture against the checkout relay. `drive.sh` defines the physical taps and full-resolution captures. A idle with keyboard down; B native Files picker, keyboard up, accepted 664-byte PNG and rejected 11 MiB PNG; C two queued rows, long press (352,358) and tapped row editor; D focused model sheet and effort, plus mode sheet; E permission reply and Return denial; F context/usage and pace; G blue multi-select, Other, second step and Submit; H `/re` list above the keyboard; I archive bar and held-create Starting inset. No native permission dialogs answered. Capture folder: `.state/composer-task9/safari/`. See the final polish record for exact edges and the remaining scroll behavior.
- **Dark PR evidence:** `.state/composer-task9/pr/desktop-queue.png` (1740×610), `desktop-meter.png` (1740×735), `phone-images.png` and `phone-question.png` (both 1206×2622). Full guide frames remain in `.state/screenshots/`. No remaining runtime finding.
