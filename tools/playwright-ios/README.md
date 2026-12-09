# playwright-ios

Run Playwright's WebKit client against **shipping Mobile Safari in a headless iOS Simulator**. This is a standalone experimental browser executable, not a browser distribution, Playwright fork, driver server or test fixture. Copy this directory anywhere to build it; the binary does not read files relative to its source, executable or working directory. Selectors, actionability, timers and assertions belong to Playwright. The document, network and input events belong to Safari.

## Run

Tested combination: macOS/arm64, Xcode with the iPhone 17 Pro (`iPhone18,1`) iOS 27.2 runtime, AXe 2.2.0 (keep its bundled frameworks beside it), Go ≥1.25 to build, **Playwright 1.65.1** in the consuming project. The wire API is private. No Python, Appium, patched browser download, host clicks or Simulator.app window required.

```sh
# From this module, install only into a directory you own:
go build -o "$HOME/bin/playwright-ios" .

# Create a dedicated, disposable device. Never share one between workers or users.
export PLAYWRIGHT_IOS_UDID=$(xcrun simctl create 'Playwright Safari' \
  com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro com.apple.CoreSimulator.SimRuntime.iOS-27-2)
xcrun simctl boot "$PLAYWRIGHT_IOS_UDID"
xcrun simctl bootstatus "$PLAYWRIGHT_IOS_UDID" -b
export PLAYWRIGHT_IOS_AXE=/absolute/path/to/axe
```

These are the only required runtime settings; supply them in the process environment or WebKit `launchOptions.env` (preserve `process.env`). The UUID must name a booted disposable device with Safari inspectable and able to open a loopback URL. The executable never selects, creates, boots, resets or deletes a device. It **does** open and close tabs, including via native Command+W on the foreground app. Use one foreground owner, native portrait size, expanded bottom address bar, English-US defaults and an unzoomed mobile page with `width=device-width,initial-scale=1,viewport-fit=cover`. Do not change chrome or cover the page while driving it. Keyboard commands can target a focused text field. Its native keyboard can cover or shift the page; subsequent taps still require the calibrated geometry and an unobstructed point. Device model/runtime are checked at startup. This has not been validated on physical phones.

```js
// In an unrelated project with playwright@1.65.1 installed:
import { webkit } from 'playwright';
const browser = await webkit.launch({executablePath: '/absolute/path/to/playwright-ios'});
try {
  const page = await browser.newPage({viewport: null, hasTouch: true});
  await page.goto('http://127.0.0.1:8080/');
  await page.getByRole('button', {name: 'Continue'}).click();
} finally { await browser.close(); }
```

With Playwright Test set `workers: 1`, `use: {browserName:'webkit', launchOptions:{executablePath:…}, viewport:null, hasTouch:true, trace:'off'}`. Set `viewport:null` on the **context**, not the launch. Do not spread a device preset: Playwright refuses `isMobile:true` or `deviceScaleFactor` with a null viewport, and its default desktop viewport would request a resize. `page.viewportSize()` can be `null`; use DOM geometry when you want the actual size. `PLAYWRIGHT_IOS_DEBUG=1 DEBUG=pw:browser` prints commands, calibrations and physical dispatches on stderr, not page payloads. A test artifact, trace recorder, browser version string or device preset is not a measurement of this phone.

For an independent acceptance check, copy `probe.mjs` into the consuming project and run `node probe.mjs /absolute/path/to/playwright-ios`. It serves unrelated HTML, checks document-start bootstrap/clock, verifies rewritten POST data at both the HTTP server and the page, records trusted touch/click counts, details and targets, and checks key pairs, form submission, exact text replacement and clearing. It also asserts native `contextmenu` parity for long press, which fails on this runtime. It does not retry assertions. On completion delete **only the device you created**:

```sh
xcrun simctl shutdown "$PLAYWRIGHT_IOS_UDID" && xcrun simctl delete "$PLAYWRIGHT_IOS_UDID"
```

## How the executable works

- `main.go` owns the private browser/context/page-proxy lifecycle in one event loop. One goroutine reads NUL-delimited JSON on fd 3; replies and events go to fd 4. Another reads Simulator RWI. Inspector requests are asynchronous: a fetch awaiting a reply must not block delivery of the route that will release it.
- `rwi.go` uses one worker-long connection to `simctl getenv <UUID> RWI_LISTEN_SOCKET`: 4-byte big-endian length + binary plist (`howett.net/plist`), containing stock inspector JSON. Select `com.apple.mobilesafari` and the **exact unique seed URL**, not the first application or tab. Match the per-page sender and correlate nested target replies separately from envelope acknowledgments. RWI sends `_rpc_reportIdentifier:`, `_rpc_forwardGetListing:`, `_rpc_forwardSocketSetup:`, `_rpc_forwardSocketData:` and `_rpc_forwardDidClose:`.
- `device.go` opens a short-lived loopback seed via `simctl openurl`. `calibrate.go` locates two colored CSS squares on a **native Simulator screenshot**. Their extents must match the seed's device-pixel ratio; their top and bottom anchors locate the viewport in screen points. This is a measurement, not a viewport override. `pageshow` alone can precede the toolbar settling. Before a tap, compare inner dimensions, zoom, visual viewport offset and the requested point to the calibration. This cannot detect every possible obstruction or change of chrome that preserves those values. It is **not** general coordinate calibration for arbitrary layouts, zoom, keyboard or orientation.
- `page.go` maps a stationary left mouse sequence to one `axe tap --tap-style physical` and a stationary right mouse sequence to `axe touch --down --up --delay 0.8`. Wait until at least 350 ms after the preceding AXe contact returned, using monotonic time. That is the two-contact interval measured on this UIKit runtime; without it, Safari can send a trusted second click and double-click to the *previous* target. The 800 ms hold delivers trusted touch events without a click on nonselectable, callout-disabled content; Safari does not deliver `contextmenu` on that content. Matched key-down/up sequences map to one `axe key` with the USB HID usage code, including Delete for clearing selected text. `Page.insertText` maps to `axe type --layout us` on the field Playwright has focused and selected. Safari can process key events after AXe returns: allow 300 ms for a key and 500 ms plus 10 ms per byte for text. This runtime delivers keyboard events to a focused editable field, not ordinary focused page items. No JavaScript click, synthetic keyboard events, value assignment, coordinate guessing or retry of a physical dispatch. Playwright's own locator actionability/polling is unchanged. `hasTouch:true` is a startup setting, **not** an implementation of `page.touchscreen.tap`.

## Private command boundary (Playwright 1.65.1)

| Disposition | Commands and scope |
| --- | --- |
| Browser façade | `Playwright.enable`, `createContext`, `createPage`, `navigate`, `closePage`, `deleteContext`, `close` (worker only). One logical context, one foreground tab at a time. `Playwright.pageProxyCreated/Destroyed`, `Target.targetCreated` and `Target.sendMessageToTarget` wrap the actual RWI target; `Target.setPauseOnStart` and `Target.resume` go to the inspector. Navigation uses `location.assign` and reports the native committed loader ID or a same-document event. |
| Native page / network | `Page.enable`, `getResourceTree`, `reload`, `setEmulatedMedia`, `overrideUserPreference`, `snapshotRect`; `Runtime.enable`, `evaluate`, `callFunctionOn`, `awaitPromise`, `releaseObject`; `Console.enable`, `Worker.enable`; `Network.enable`, `setExtraHTTPHeaders`, `setInterceptionEnabled`, `setResourceCachingDisabled`, `addInterception`, `interceptWithRequest`, `interceptRequestWithError`, `interceptRequestWithResponse`. Forwarding a command is not certification of all its options. The POST translation is for UTF-8 text, not arbitrary binary data. |
| Document and history | `Page.setBootstrapScript`: pass the actual script to native document start after adding a same-document navigation observer. Its per-tab console marker becomes `Page.navigatedWithinDocument`. Add the known main-frame ID to native lifecycle events. `Page.goBack` / `goForward` invoke real history traversal; valid same-document destinations only tested. |
| Selector world | Native Safari lacks `Page.createUserWorld`. Alias only `__playwright_utility_world__` to each normal context using a negative logical ID; `Runtime.evaluate` maps it back. `DOM.resolveNode` returns a handle to the same object via `Runtime.callFunctionOn`. **No isolated world**: page code and selectors share globals. Use only trusted pages. No mapping to Safari's private extension worlds. |
| Element/input | `DOM.getContentQuads` returns axis-aligned client rectangles, not true transformed quads. `DOM.scrollIntoViewIfNeeded` uses nearest block and inline scrolling; no sub-rect. `Input.dispatchMouseEvent`: unmodified stationary left or right `down`/`up` only; right maps to a native long press, not guaranteed to emit `contextmenu`. A buttonless move is acknowledged as a click prelude, not delivered as hover. `Input.dispatchKeyEvent`: matched, unmodified Enter, Escape, Tab, Space, arrow keys, Home, End and Delete presses in editable fields. `Page.insertText`: physical keyboard entry of US-layout text, including replacement of selected text during fill. No drag, hover, deliberate double-click, multi-touch, held keys, modifier combinations or general mouse semantics. |
| Startup acknowledgments, **not implemented features** | `Dialog.enable` does not handle dialogs. `Playwright.setDownloadBehavior(allow)` does not configure downloads or produce download artifacts. `Playwright.setLanguages([en-US])`, `Emulation.setActiveAndFocused(true)`, `setAuthCredentials([])`, `Page.setTouchEmulationEnabled(true)`, `setForcedColors(None)`, `Network.setEmulateOfflineState(false)` accept only the indicated values. `Page.overrideUserAgent` accepts only the desktop UA Playwright sends by default and **retains the actual mobile UA**. `Page.overrideSetting` acknowledges only the seven port defaults sent with `viewport:null` (fullscreen, notifications, pointer lock, month/week inputs, fixed backgrounds, push API); it does not change Safari's settings. |

Use Playwright's ordinary headless pipe launch only. The binary uses fd 3/4 and doesn't interpret custom browser CLI switches, a profile directory, proxy server, or headful/window settings. Playwright options that do not generate a pipe command are not validated by the bridge. Unknown browser and target protocol commands are rejected. In particular no `Emulation.setDeviceMetricsOverride`, `Page.setScreenSizeOverride` or rotation; there is **no fixed viewport impersonation**. No full browser profile isolation: cookies and site data survive across logical contexts. No popups/multi-tab, iframe/OOPIF guarantees, complex target swaps, worker automation, downloads, tracing/video, OS dialogs, service-worker routing or verified cancellation/recovery on crashes. Use ordinary patched Playwright WebKit when those semantics are the subject of the test. Use this lane when real foreground Mobile Safari behavior is.
