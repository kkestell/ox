# playwright-ios

A standalone Go executable that connects Playwright's WebKit backend to shipping Mobile Safari in a headless iOS Simulator. Playwright owns selectors, actionability and assertions. Safari owns the document, network and input events. Input commands use AXe, not JavaScript clicks, key events or field assignments.

## Setup

Supported configuration: macOS arm64, Playwright **1.65.1**, AXe **2.2.0** with its bundled frameworks, Go 1.25+, Xcode with the **iPhone 17 Pro (`iPhone18,1`), iOS 27.2 (24B8117), portrait**. Other orientations, device models and runtime versions are outside the contract. No Simulator.app, Appium, patched Playwright or browser download is required.

```sh
cd tools/playwright-ios
go build -o playwright-ios .
export PLAYWRIGHT_IOS_EXECUTABLE="$PWD/playwright-ios"
export PLAYWRIGHT_IOS_AXE="$(command -v axe)"
export PLAYWRIGHT_IOS_UDID=$(xcrun simctl create 'Playwright Safari' \
  com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro com.apple.CoreSimulator.SimRuntime.iOS-27-2)
xcrun simctl boot "$PLAYWRIGHT_IOS_UDID"
xcrun simctl bootstatus "$PLAYWRIGHT_IOS_UDID" -b
```

Give one worker **exclusive foreground use** of this disposable device. Do not use `booted` in another Simulator job. The executable opens and closes Safari tabs; it never provisions, selects or deletes devices. Use the default expanded bottom address bar, English-US keyboard, and an unzoomed mobile page with `width=device-width,initial-scale=1,viewport-fit=cover`.

```ts
import { defineConfig } from '@playwright/test';
export default defineConfig({
  workers: 1,
  use: { browserName: 'webkit', viewport: null, hasTouch: true, trace: 'off',
    launchOptions: { executablePath: process.env.PLAYWRIGHT_IOS_EXECUTABLE } },
});
```

The executable needs `PLAYWRIGHT_IOS_UDID` and `PLAYWRIGHT_IOS_AXE`; the consumer chooses its `executablePath`. Do not spread an emulated device preset. The viewport and user agent are Safari's own. `page.viewportSize()` can be null. For a timestamped command and trusted-event log, set `PLAYWRIGHT_IOS_DEBUG=1 DEBUG=pw:browser`. Use trusted test pages only; Playwright's utility world shares the page's globals.

## Contract

| Action | Behavior and boundary |
| --- | --- |
| `locator.tap`, `touchscreen.tap`, stationary left `click`, `check` | One physical contact at the calibrated screen point. Independent taps are separated by the measured 350 ms UIKit multi-tap interval. The observer is armed before dispatch and waits for a trusted click, not AXe process exit. A page that consumes the touch can suppress the compatibility click. No repeated physical dispatch to make a radio select. |
| Keyboard-up and scrolled targets | At native scale Safari's client coordinates are relative to the visual viewport. Visible points use the calibrated screen origin even when `visualViewport.offsetTop` is nonzero. `locator.scrollIntoViewIfNeeded()` is programmatic nearest-edge scrolling; it is **not** a physical swipe. |
| Long press | Stationary `click({button:'right'})` holds one contact for 800 ms. On nonselectable content with native callouts disabled, Safari sends trusted touchstart/touchend, no click and no `contextmenu`. A native callout can cancel the touch. This is not desktop right-click parity. |
| Text entry | Tap a text input or textarea to activate the native keyboard. `fill`, clearing a selection with Delete, and `pressSequentially` use physical US-layout keys. Printable ASCII only. Completion is observed from trusted key releases, including repeated characters. Physical typing can also produce Shift events; `keyboard.insertText` does **not** provide keyless insertion. No IME, arbitrary Unicode or multiline paste. |
| Hardware keys | Unmodified Enter, Escape, Tab, Space, arrows, Home, End and Delete in an activated editable field. Tab can change focus. Safari does not deliver these uniformly to noneditable DOM elements even when UIKit receives the HID events. Noneditable locator presses are rejected. |
| Documents and network | Main-frame `goto`, reload, same-document back/forward, document-start init scripts, Playwright clock, UTF-8 POST interception/rewrite via `route.continue`, native viewport PNG screenshots, ordinary DOM reads and locator assertions. No binary POST guarantee, isolated selector world or general frame/process-swap support. |
| Explicit rejections | `selectOption` (Playwright's stock helper assigns the selection and emits untrusted events), non-text date fill, locator `dispatchEvent`, viewport emulation, mouse wheel and modified keys. A native select picker and physical scroll gesture do not have adapter mappings. |

One foreground tab and one logical context at a time, **not** a fresh Safari profile: cookies and site data persist. No drag, hover, deliberate double-click, held-key semantics, multi-touch, popups, downloads, OS dialog handling, trace recording or video. Unknown browser/target commands are rejected. Some public APIs have no distinct wire command: e.g. a buttonless mouse move looks identical to a click prelude and cannot be rejected as hover in isolation. Playwright can retry protocol errors inside locator actions. A startup acknowledgement of a default setting is not emulation of that feature.

## Verify

The TypeScript suite serves its own HTML and uses the `playwright-ios` binary in this directory, independently of any consuming project. The HTML records event target, trust and order alongside resulting state.

```sh
npm ci
npx tsc --noEmit
go vet ./... && go test ./...
npm test -- --workers=1 --retries=0
```

On completion, delete **only the device you created**:

```sh
xcrun simctl shutdown "$PLAYWRIGHT_IOS_UDID" && xcrun simctl delete "$PLAYWRIGHT_IOS_UDID"
```

## Wire boundary

Playwright speaks its private NUL-delimited WebKit protocol on fd 3/4. The adapter registers with the simulator's RWI Unix socket after Safari requests the unique seed URL. It attaches only to that exact document, then correlates enveloped requests with the native target. Before sending Command-W it checks the owned tab's native visibility; it acknowledges closure only after Safari no longer lists that page ID. It measures two colored marks on a native screenshot instead of guessing the toolbar inset. DOM rectangles are axis-aligned, not transformed quads. The adapter aliases Playwright's utility context to the normal execution context, guards known synthetic input helpers for this pinned version, and forwards supported inspector operations. The binary embeds its input observer; it does not load files relative to its install directory.
