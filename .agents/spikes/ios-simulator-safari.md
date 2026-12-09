# Unchanged Playwright tests on Simulator Safari

**Yes for `navigation.spec.ts`; no as a drop-in replacement for Ox’s `phone` project.** Playwright 1.65.1 ran its own selectors, actionability checks, request listeners and assertions against Mobile Safari 27.2 in a headless iPhone 17 Pro Simulator. No spec, fixture, client, dependency or Playwright source was modified. The stock inspector can intercept requests and install code before the first inline script. All 70 navigation taps worked. A separate adjacent-button stress probe recorded **four wrong-target events in 48 requested clicks**. A green navigation run does not make the input layer generally dependable. No synthetic DOM clicks were used.

## Reproduce

Use a **disposable**, booted iPhone 17 Pro running iOS 27.2, portrait, Safari with the expanded bottom address bar and Web Inspector available. Do not point the bridge at a working Simulator: it opens and closes Safari tabs. The test device was `924223B5-5710-45D7-A0C4-8041C777363C` (Ox Safari Spike). It was shut down and deleted after measurement; Ox Dev remained booted and untouched. The bridge needs Python 3.11+, Xcode’s `xcrun` and a local AXe executable (tested with 2.2.0). No Appium server, SafariDriver, Simulator.app window, system installation or Playwright browser download is required for `ios`.

```sh
# From the root; provide the new disposable device’s actual UDID.
export OX_IOS_UDID='YOUR-DISPOSABLE-SIMULATOR-UDID'
export OX_IOS_AXE="$PWD/.state/ios/axe/axe"
export OX_IOS_LOG="$PWD/.state/ios/commands.log"    # optional; appends one worker’s commands/events
xcrun simctl getenv "$OX_IOS_UDID" RWI_LISTEN_SOCKET
cd cmd/ox/web
npm ci
python3 ios/probe.py                               # raw inspector behavior
node ios/features.mjs                              # public Playwright API probe
npx playwright test navigation.spec.ts --project=ios --workers=1 --repeat-each=10 --retries=0
node ios/stress.mjs                                # independent bounded run; nonzero on any mismatch
```

`playwright.config.ts` only adds `ios` when `OX_IOS_UDID` is set; it selects navigation only and runs one worker at a time. The existing global setup builds the current client and Go relay. Each test runs its own unchanged Unix-socket stand-in and loopback relay. Network assertions inspect the request Safari actually sent; the adapter neither submits a substitute RPC nor manufactures the assertion result.

## Design and upgrade boundary

```text
unchanged test → Playwright Test → WKBrowser / WKPage
                                  │ executablePath, fd 3 → / fd 4 ←, NUL-delimited UTF-8 JSON
                                  ▼
                           ios/browser.py
                             ├─ ios/inspector.py → Simulator RWI_LISTEN_SOCKET
                             │    4-byte big-endian length + binary plist → Safari → WebContent
                             ├─ simctl openurl <udid> <unique loopback seed URL>
                             └─ AXe tap / key-combo --udid <udid> → Simulator digitizer / keyboard
```

One inspector connection per worker, one foreground tab per test. The seed page signals `pageshow` to a temporary HTTP listener. Match `com.apple.mobilesafari` and the **exact seed URL** in its listing; never pick the first app/tab. Report a logical page proxy and the actual target to Playwright, and forward inspector events in target order. Teardown detaches the inspector and sends Command+W to close the tab. The context is not a Safari profile: all tabs share Safari’s cookie jar/site data. The fixture’s separate loopback origins isolate this suite’s origin-scoped storage, **not** host-scoped cookies. This is for loopback, single-main-frame pages.

`ios/browser.py` depends on the private `PipeTransport` in `server/pipeTransport.ts`, `WKConnection`’s page-proxy multiplexing, `WKBrowser`/`WKBrowserContext`’s create/event/reply order, `WKPage`’s frame/loader/lifecycle handling, `WKExecutionContext`’s world and handle semantics, `wkInput`’s mouse sequence and `WKInterceptableRequest`’s **base64** POST representation. In this installation those sources are bundled in `playwright-core/lib/coreBundle.js`; the installed WebKit revision is 2388. Also versioned independently: Apple’s plist handshake and target/inspector schema, AXe CLI, Safari chrome geometry and Simulator runtime. Repeat the probes and capture the command inventory on upgrades.

**Alternative found in this installed Playwright version:** `webkit.connectOverCDP` dispatches to a WebView RDP backend (`connectOverRDP`, `WVBrowser`, `WVPage`) that can attach to Mobile Safari via a `/json` + WebSocket proxy. Stock Safari really is inspectable; it just does not implement the patched browser executable API. `WVBrowser.doCreateNewContext` and `WVBrowserContext.doCreateNewPage` both throw `Not supported`. This is not a straight replacement for the suite’s ordinary fresh `page` fixture. It is worth evaluating a fixture that attaches to one pre-created tab, rather than maintaining two implementations of Web Inspector adaptation. Such a design must still prove isolation and trusted input.

## Protocol inventory

These are **all distinct commands** used for the navigation run, including envelopes and shutdown. **Pass** = executed by stock Safari; **emulate** = translated or implemented by the bridge; **impossible here** = the requested general feature is not implemented; only test defaults were acknowledged. A successful default reply in the last category is not a capability claim.

| Commands | Disposition and actual behavior |
| --- | --- |
| `Playwright.enable`, `Playwright.close` | Emulate: pipe handshake; exit worker bridge, not Safari. |
| `Playwright.createContext`, `Playwright.deleteContext` | Emulate one logical context; delete detaches and closes its tab. No independent data store. |
| `Playwright.createPage` | Emulate with `simctl openurl`, inspector attachment and `Playwright.pageProxyCreated` / `Target.targetCreated`; `Playwright.pageProxyDestroyed` on teardown. |
| `Playwright.navigate` | Emulate via stock `Runtime.evaluate(location.assign(...))`; return the committed loader ID for a new document, none for a same-document event. |
| `Playwright.setDownloadBehavior`, `Playwright.setLanguages` | Impossible here: no download policy or per-context language support. Accept startup defaults only in the tested configuration. |
| `Target.sendMessageToTarget` | Emulate outer Playwright acknowledgment and ID/envelope correlation; pass the stock target envelope over RWI. Native `Target.setPauseOnStart(true)` on attach; `Target.resume` can pass through if a provisional target is paused. |
| `Dialog.enable`, `Emulation.setAuthCredentials` | Impossible here: no native-dialog bridge or HTTP auth. The tests use neither. |
| `Emulation.setActiveAndFocused`, `Emulation.setDeviceMetricsOverride`, `Emulation.setOrientationOverride`, `Page.setScreenSizeOverride`, `Page.setTouchEmulationEnabled` | Emulate the fixed configuration by using a foreground portrait touch device; no activation, resizing, screen spoofing or rotation in response to these commands. Measured CSS viewport 402×714 at 3×; not the patched WebKit project’s 402×778. |
| `Page.enable`, `Page.getResourceTree`, `Page.reload`, `Page.setEmulatedMedia`, `Page.overrideUserPreference` | Pass. Also remember the main-frame ID from the real tree. Preferences observed: color scheme, reduced motion, contrast. |
| `Page.overrideUserAgent`, `Page.overrideSetting`, `Page.setForcedColors`, `Network.setEmulateOfflineState` | Impossible here as general overrides. Keep Safari’s real mobile UA/settings, real network, normal colors. The patched port sends fullscreen, notifications, pointer lock, month/week inputs, fixed backgrounds and Push API settings; this bridge does not apply them. |
| `Page.createUserWorld` | Emulate the **name**, not isolation. Native response was `'Page.createUserWorld' was not found`. Pair each normal context with a synthetic utility context, mapping its negative ID back to the original context. No use of Apple’s internal execution worlds. |
| `Page.setBootstrapScript` | Emulate/extend by prepending the same-document event observer, then **pass** the script to stock `Page.setBootstrapScript`. Native execution is at document start. |
| `Page.goBack`, `Page.goForward` | Emulate via stock `Runtime.evaluate(history.back()/forward())`. Measured cases have a valid destination; no-history/error behavior not implemented. |
| `Runtime.enable`, `Runtime.callFunctionOn`, `Runtime.releaseObject`, `Console.enable`, `Worker.enable`, `Network.enable`, `Network.setExtraHTTPHeaders` | Pass. Playwright sends its real injected selector/expectation JS through `Runtime`; nothing returns hardcoded elements. |
| `Runtime.evaluate` | Pass after mapping the synthetic context ID, if present. |
| `DOM.getContentQuads`, `DOM.scrollIntoViewIfNeeded` | Emulate on the real remote object via `Runtime.callFunctionOn`: DOM client rectangles and nearest `scrollIntoView`. Rectangles are not transformed quads; single frame and no sub-rect scrolling. |
| `Input.dispatchMouseEvent` | Emulate the move/down/up sequence as **one native left tap** on up. Physical AXe input, no move/hover, independent down/up, drag or right button semantics. |

RWI handshake verbs sent: `_rpc_reportIdentifier:`, `_rpc_forwardGetListing:`, `_rpc_forwardSocketSetup:`, `_rpc_forwardSocketData:`, `_rpc_forwardDidClose:`. Receive app list/connection and listing messages, then `_rpc_applicationSentData:`; unwrap `Target.dispatchMessageFromTarget`. Native `Page.loadEventFired` / `Page.domContentEventFired` lack Playwright’s `frameId`; attach the known main-frame ID. Keep real `Page.frameNavigated` loader IDs. A document-start `navigation.currententrychange` listener reports actual `location.href` via a per-bridge console marker; turn it into `Page.navigatedWithinDocument` (stock did not emit one on a hash change). Forward `Network` lifecycle events; convert stock text `request.postData` into the base64 expected by `WKInterceptableRequest`. `Runtime.executionContextCreated` supplies the underlying context. Unknown browser commands error; the fixed-device configuration commands above are **no-ops**, not a complete emulator.

## Evidence

Raw inspector probe (`ios/probe.py`, no Playwright involvement):

- `Page.setBootstrapScript({source:'window.fromBootstrap="before inline"'}) → {}`; `Page.reload → {}`; after `Page.loadEventFired`, `Runtime.evaluate('window.first') → "before inline"`. `window.first` was assigned by the first inline script, not by the probe after load.
- `Network.enable → {}`, `Network.setInterceptionEnabled({enabled:true}) → {}`, `Network.addInterception({url:'http://127.0.0.1:60098/intercept',stage:'request'}) → {}`. Safari emitted `Network.requestIntercepted` for GET `/intercept`, request ID `0.39`. `Network.interceptRequestWithResponse({requestId:'0.39',status:200,content:'from inspector',…}) → {}`. `Runtime.awaitPromise` for the page’s fetch returned `"from inspector"`; the server saw only `/`, `/favicon.ico`, `/`. The intercept was not a proxy rewrite or a fetch monkey-patch.
- AXe 2.2.0 `tap -x 200 -y 300 --tap-style physical` on a calibration page: `pointerdown`, `touchstart`, `mousedown`, `click`, all `isTrusted === true`, all CSS `(200,238)`. A second page’s real button took a Playwright click at CSS `(27.42,218)`, returned `isTrusted === true` at `(27,218)` and pushed an entry that Back and Forward traversed. In this fixed layout the bridge sends `(x, y+62)` in **screen points**, not screenshot pixels. This calibration is not valid for a zoomed, rotated or keyboard-covered page without remeasurement.

Using the **public Playwright API** (`ios/features.mjs`), `page.addInitScript` and `page.clock.install({time: 2001-01-01})` made the first inline script record `["first", 2001]`; a 30-second timer fired on `page.clock.fastForward(30000)`. `page.route("**/echo")` read `"original"` from the intercepted POST. `route.continue({postData:"rewritten"})` sent `Network.interceptWithRequest({requestId:"0.76",postData:"cmV3cml0dGVu"})`: **both the server and page received `"rewritten"`**. A default PNG `page.screenshot()` through `Page.snapshotRect` returned 1206×2142 (the web viewport at 3×, not the surrounding Safari UI).

Additional commands in the capability and stress probes: **pass** `Network.setInterceptionEnabled`, `Network.setResourceCachingDisabled`, `Network.addInterception`, `Network.interceptWithRequest`, `Network.interceptRequestWithError`, `Network.interceptRequestWithResponse`, `Runtime.awaitPromise`, `Page.snapshotRect`; **emulate** `DOM.resolveNode` (clone the handle in the same real context via `Runtime.callFunctionOn`, no real cross-world adoption). All other commands were in the navigation inventory.

### Navigation results

During development the initial raw-coordinate click missed; measuring the trusted event fixed it. Two pre-measurement spec runs stopped at the third test in `createPage` (15.6 and 11.1 s); the second diagnostic showed `page=None, app=None` although the seed page had loaded. Those were attachment failures, not failed assertions or taps. Replacing fresh inspector connections with a worker-long connection, handling both app discovery messages and acquiring fresh page senders gave six distinct attached tabs in a bounded lifecycle probe. The next complete spec took 13.5 s: six passed (1.4, 1.4, 2.0, 3.4, 2.0, 1.2 s in spec order), one desktop skip.

**Ten repetitions on the same device, no retries, no failures:** 60 passed, 10 expected desktop skips, 0 unexpected, 0 flaky, 109.08 s wall time. The protocol trace recorded exactly 70 native tap dispatches for 70 requested clicks. Results below are test durations in seconds from the Playwright JSON reporter, in repetition order; skip times include fixture setup. No failed run was discarded.

| Test (`navigation.spec.ts` line) | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | Result |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Listing/catalog/selected session (37) | 3.01 | 1.43 | 2.33 | 2.29 | 2.58 | 1.50 | 1.38 | 2.46 | 1.33 | 2.31 | 10 pass |
| Another session URL shows its content (53) | 1.78 | 1.32 | 1.04 | 1.04 | 1.10 | 1.38 | 1.38 | 1.02 | 1.39 | 1.03 | 10 pass |
| Refused session (65) | 1.69 | 1.48 | 1.54 | 1.56 | 1.58 | 1.51 | 1.48 | 1.75 | 1.44 | 1.58 | 10 pass |
| Desktop Files (74) | 0.54 | 0.55 | 0.55 | 0.54 | 0.55 | 0.56 | 0.56 | 0.56 | 0.55 | 0.55 | 10 skip |
| Files / Back / Forward stack (90) | 2.03 | 2.04 | 2.03 | 2.02 | 2.05 | 2.04 | 2.04 | 2.04 | 2.03 | 2.03 | 10 pass |
| Back from linked file (117) | 2.06 | 1.56 | 1.53 | 1.55 | 2.09 | 2.12 | 1.51 | 2.10 | 1.58 | 1.55 | 10 pass |
| Another session closes the file (129) | 1.05 | 1.02 | 1.01 | 1.03 | 1.05 | 1.08 | 1.06 | 1.43 | 1.06 | 1.03 | 10 pass |

### Independent stress result — not green

`ios/stress.mjs` ran once after the ten navigation repetitions. It creates six tabs on one origin, checks the init-script token and absence of the preceding tab’s `sessionStorage`, holds the first of two concurrently intercepted POSTs until the rewritten second reply reaches the page, then alternates taps across adjacent 42×32 CSS-point buttons, before and after scrolling. It inspects the **first DOM click recorded after each request**, including target and `isTrusted`; it does not retry a failed assertion. The target buttons have no application behavior that could make a wrong tap look correct.

| Check | Result |
| --- | --- |
| Fresh document and tab storage | 6/6 passed |
| Out-of-order POST pair, payload and delivery order checked on both ends | 6/6 passed |
| Initial four targets | **20/24 passed** |
| Same targets after scrolling one viewport | 24/24 passed |

**Every failure:** cycles **2, 3, 4 and 6**, first A→B transition, one failed check per cycle. B’s box was `(46,4,42,32)`, requested center CSS `(67,20)`, AXe screen `(67,82)`; the first click observed for B was trusted but reported **A at `(25,20)`**, A’s previous center. In each failing cycle the pipe received **two** down/up sequences at B’s center for one `locator.click()`; the two passing cycles got one. Total: **52 physical taps for 48 requested clicks**. The probe exited 1; it was not rerun. The trace establishes the mismatch and Playwright’s additional dispatch, not whether AXe repeated a previous touch, Safari retargeted it, or a delayed click crossed operations. Next diagnostic: correlate timestamped touch/pointer/click sequences with the HID command boundaries. Do not mask it with retries or a fixed sleep.

Local evidence: `.state/ios/nav-ten.{json,txt,log}`, `.state/ios/features.log`, `.state/ios/stress{.log,-result.txt}`. With `OX_IOS_UDID` unset the unmodified `desktop`/`phone` projects also passed: 78 passed, 10 existing skips. Web unit tests: 119 passed; `npm run lint` passed.

## Coverage beyond navigation

Inventory from `rg` over **all** `cmd/ox/web/tests/*.spec.ts`, not a claim that those suites passed:

- **Common operations:** `getByRole`, `getByText`, nested/filter locators, DOM-dependent assertions, `evaluate`, `focus`, text/attributes, `expect.poll`, `boundingBox`, and ordinary checks/clicks use the real page plus Playwright’s injected scripts. Visibility/count/URL assertions, clicks, request listeners, `postDataJSON`, `waitForRequest`, reload, fragment/history navigation are directly exercised above. Additional assertion forms and `check()` are plausible, not independently certified. Page geometry is approximate for transformed or nested content.
- **`shell`, `connection`, `unread`:** the unchanged fixture’s `start`, `stop`, `notify` need no Safari adapter. EventSource/reconnect, browser load/visibility events, route gates, pre-document notification stubs and mock timers are the relevant features. The tests also need `route.continue()` and POST replacement, not just interception registration. `unread` uses keyboard Escape; OS notification delivery is *not* what its JS stub tests.
- **`sidebar`:** plain tabs/groups, reload persistence within a tab and real left-tap actionability are viable. Dialogs here are app DOM, not Safari dialogs. Filling/typing, `pressSequentially`, Enter/Escape/Tab/arrows and `click({button:'right'})` need real input semantics. A tap alone cannot produce a right-click. Measure long press and hardware HID key mappings, focus, soft-keyboard viewport and trusted event order rather than dispatching JS events.
- **`transcript`:** screenshots use `Page.snapshotRect` on WebKit; screen recordings, trace screencasts and all screenshot options are different features. Text-selection tests drag with `page.mouse.move/down/up` and require an actual selection; a drag reduced to the final tap is wrong. Tests also use keyboard scrolling/toggling, focus, `scrollIntoViewIfNeeded`, `viewportSize` and arbitrary `setViewportSize`. One test at line 79 explicitly uses `project.name === "phone"`; **`ios` takes its desktop branch** and requests widths 1440/760. A real 402-point iPhone does not resize to these on request. Keep synthetic resize/desktop-pointer tests on the patched browser, or change their product requirement; claiming success by changing only Playwright’s recorded viewport would be false.
- **`layout`:** the desktop describe block skips `ios` by name. Its separator drags, keyboard resizing and 700/701 px breakpoints belong on the desktop emulator, not on this fixed phone.

**What remains:** use a real per-context data store/device reset if isolation is a requirement; maintain tab/target lifecycle across origins, process swaps, crashes, popup and iframe contexts; support actionability in isolated worlds, cross-frame handles and exact geometry; derive input coordinates from current chrome, visual viewport and keyboard rather than a fixed offset; add trusted key, modifier, hold/drag and text input with explicit semantics; exercise delayed routing, streaming, errors, redirects, data encodings and response bodies; add trace artifacts and reject unsupported options rather than acknowledging defaults generally. Evaluate upstream’s `WVPage` before expanding this pipe emulator. Retain `phone` for repeatable viewport and pointer tests; use a dedicated Simulator lane for the behaviors that must be true of shipping Safari.
