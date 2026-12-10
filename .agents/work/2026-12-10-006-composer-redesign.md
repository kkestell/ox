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
