# Standalone Playwright executable for Simulator Safari

**An unrelated Playwright 1.65.1 consumer can launch real Mobile Safari through a standalone Go binary.** The generic probe passed, then Ox's unchanged `navigation.spec.ts` passed ten repetitions: **60 passed, 10 expected desktop skips, zero unexpected, zero flaky, 140.37 seconds**. These are measurements of the Go bridge at `07e26d97`, not of the earlier Python prototype. This is useful as a dedicated mobile acceptance lane, not as a replacement for Playwright's browser isolation or emulated viewport projects.

## What moved out of the client

[`tools/playwright-ios/`](../../tools/playwright-ios/) is a separate Go module. Its [README](../../tools/playwright-ios/README.md) covers building it anywhere, preparing a disposable device, running unrelated Playwright tests, command dispositions and known limits. Its sole Go dependency is a binary plist implementation. `cmd/ox/web/ios/` is gone. Against the pre-spike client the **only web diff** is `cmd/ox/web/playwright.config.ts`: an opt-in project using the supplied executable, one worker, `viewport:null`, `hasTouch:true`, no tracing. The application, fixtures, specs, Playwright and both normal projects are unchanged. The tool doesn't import or locate Ox.

```text
any consumer → Playwright WebKit client → fd 3/4 private pipe → playwright-ios
  → worker-long RWI Unix socket → Safari tab → actual page, JS and network
  → simctl openurl / screenshot → seed document and native coordinate calibration
  → AXe physical tap / Command+W → foreground Simulator input only
```

The bridge owns pipe/page-proxy and target correlation, not selector execution. Single logical context and single tab, **not** a fresh Safari profile. The utility-world name is mapped onto the page world, **not** isolated. Unknown protocol commands are rejected. There is no device emulation: the real mobile UA and viewport are preserved even when Playwright's desktop-port startup commands arrive. Only independent stationary left clicks are translated to input. Screen points are measured anew on each seed page from native pixels, checked against current page geometry before dispatch; the 350 ms UIKit single-tap interval is retained. No input replay, host screen/window control, hardcoded response to a selector or substitute network fetch. See the README for restrictions on zoom, chrome, keyboard, OS/runtime, pointer semantics, navigation and storage.

## Standalone acceptance, before Ox

New disposable iPhone 17 Pro `BE298D87-3CD6-483B-8C49-78316D51DF5C`, iOS 27.2 build 24B8117, AXe 2.2.0, Go 1.27.4 on macOS arm64. Created, booted, used and deleted with `simctl`; Simulator.app was not opened. The previously running Ox Dev device was not used. No system installation. The standalone consumer was `/tmp/playwright-ios-consumer.kxqhQ8`: a copy of `tools/playwright-ios/probe.mjs` plus a symlink to already installed Node dependencies. It imports `playwright`, not an Ox fixture. The binary ran there, with no Python or Ox environment variables. The external project uses an absolute `executablePath` and `newPage({viewport:null,hasTouch:true})`.

- The **first inline script** read `["installed", 2001]`; advancing the installed clock 30 seconds fired its timer. The init script was not evaluated after load to manufacture a result.
- `page.route('**/echo')` read POST `original`; `route.continue({postData:'rewritten'})` delivered exactly one POST containing `rewritten` to the real HTTP server. Its response arrived as `rewritten` in the waiting page.
- Safari itself reported `402 × 714`, DPR 3, Mobile Safari 27.2 UA. The calibration found CSS→screen translation `(0,+62)` points. The underlying **native** screenshot was `1206 × 2622` pixels. No consumer set a width, height or pixel ratio.
- Two locator clicks `AB`, then eight unpaced coordinate clicks `ABBAABBA`. The page (which listens for `dblclick`) recorded exactly ten trusted `touchstart`, ten trusted `touchend`, ten trusted `click` with `detail=1`, each at the intended target in order, and **zero `dblclick`**. Exactly ten native dispatches. Both adjacent and identical targets tested.

**Development failures, not hidden retries:** the first probe refused missing `overrideSetting.value` on three startup defaults where Playwright omits `isMobile`. The second probe's calibration contact didn't arrive despite `pageshow`. The third learned that `simctl io screenshot … -` creates a file named `-`, not stdout. The fourth caught `pageshow` reporting transient height 874 while the final viewport was 714: Playwright's locator polling failed without a native dispatch. The measured build uses two native screenshot marks at known CSS offsets from opposite vertical edges; both must have their full native extents. It does not depend on the initial page height. Probe five passed all checks above. This does **not** prove the chrome cannot move later while retaining the same viewport dimensions.

## Ox as an external acceptance consumer

Build the executable anywhere, then select it explicitly. From the checkout, with the disposable UUID and AXe configured as in the tool's README:

```sh
export PLAYWRIGHT_IOS_EXECUTABLE=/absolute/path/to/playwright-ios
cd cmd/ox/web
npx playwright test navigation.spec.ts --project=ios --workers=1 --repeat-each=10 --retries=0
```

Only this opt-in project knows `PLAYWRIGHT_IOS_EXECUTABLE`. The executable itself needs `PLAYWRIGHT_IOS_UDID` and `PLAYWRIGHT_IOS_AXE`; the stand-in server, real loopback relay and request assertions need no adapter. Setting `PLAYWRIGHT_IOS_DEBUG=1 DEBUG=pw:browser` records the inventory. The measured run used the JSON and line reporters. An initial shell command timed out before the runner started; its output was empty, and it ran no tests. No spec failure was rerun or dropped.

**New test durations in milliseconds**, in repetition order; JSON reporter wall time 140374.502 ms. Each result had one attempt. Sixty tab calibrations all measured 402×714 at `(0,+62)`. Seventy actual tap commands for seventy requested clicks. The skip row includes the ordinary fixture setup time.

| Spec line / case | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | Result |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 37 listing/catalog/selected session | 3104 | 2457 | 1430 | 1298 | 1269 | 1357 | 1326 | 1346 | 1312 | 1306 | 10 pass |
| 53 another session URL | 2668 | 2655 | 1580 | 1420 | 1367 | 1376 | 1376 | 1368 | 1399 | 1354 | 10 pass |
| 65 refused session | 1971 | 2158 | 1559 | 1466 | 1412 | 1447 | 1497 | 1545 | 1463 | 1503 | 10 pass |
| 74 desktop Files | 628 | 547 | 565 | 568 | 557 | 570 | 567 | 550 | 557 | 544 | 10 skip |
| 90 Files history | 4803 | 3434 | 3285 | 3291 | 3253 | 3304 | 3286 | 3253 | 3266 | 3260 | 10 pass |
| 117 linked file Back | 4253 | 2795 | 2785 | 2774 | 2780 | 2820 | 2765 | 2765 | 2781 | 2773 | 10 pass |
| 129 another URL closes file | 2162 | 1347 | 1298 | 1216 | 1276 | 1302 | 1367 | 1281 | 1215 | 1237 | 10 pass |

**Observed command inventory:** the Go navigation trace included these methods (grouped by receiver; the README explains what each does):

- `Playwright`: `enable`, `createContext`, `setDownloadBehavior`, `setLanguages`, `createPage`, `navigate`, `deleteContext`; pipe shutdown `close`.
- `Target`: `sendMessageToTarget` / `dispatchMessageFromTarget` envelopes. On attach the bridge itself issued `setPauseOnStart`.
- `Page`: `enable`, `getResourceTree`, `reload`, `goBack`, `goForward`, `createUserWorld`, `setBootstrapScript`, `overrideUserAgent`, `setEmulatedMedia`, `overrideUserPreference`, `setForcedColors`, `setTouchEmulationEnabled`, `overrideSetting`.
- `Runtime`: `enable`, `evaluate`, `callFunctionOn`, `releaseObject`. `DOM`: `getContentQuads`, `scrollIntoViewIfNeeded`. `Network`: `enable`, `setEmulateOfflineState`, `setExtraHTTPHeaders`.
- `Console.enable`, `Worker.enable`, `Dialog.enable`, `Emulation.setActiveAndFocused`, `Emulation.setAuthCredentials`, `Input.dispatchMouseEvent`.
- Additional in the **new standalone** probe: `DOM.resolveNode`, `Network.setInterceptionEnabled`, `Network.setResourceCachingDisabled`, `Network.addInterception`, `Network.interceptWithRequest`. Native `Page.snapshotRect` and fulfill/abort were investigated on the earlier prototype, **not** measured here. There were no device metrics, screen size or orientation override commands.

## Full suite on Simulator Safari

The opt-in `ios` project discovers all seven spec files. `npx playwright test --project=ios --workers=1 --retries=0` ran all 44 cases once on a fresh iPhone 17 Pro, iOS 27.2, with the same Go bridge. **21 passed, 16 failed, 7 explicitly desktop-only cases skipped; 568.33 seconds.** No spec or skip condition was changed. These results are separate from the ten navigation-only repetitions above.

| Spec | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| connection | 3 | 1 | 0 |
| layout | 0 | 0 | 6 |
| navigation | 5 | 1 | 1 |
| shell | 1 | 0 | 0 |
| sidebar | 9 | 9 | 0 |
| transcript | 0 | 4 | 0 |
| unread | 3 | 1 | 0 |

**Twelve failures reached an unsupported input command.** Six sidebar cases (lines 333, 394, 414, 447, 542, 584) attempted a right-click; `Input.dispatchMouseEvent` rejected it. Sidebar line 135 opened the Add Workspace dialog but `fill()` needed `Page.insertText`. Transcript lines 23 and 166 attempted mouse movement with a button held for drag selection. Transcript lines 78 and 302 and unread line 183 requested Enter, Space and Escape, respectively; `Input.dispatchKeyEvent` is unsupported. None of the transcript cases reached a viewport-resize failure in this run. These are the first blocking operations, not proof that the rest of each test would pass.

**The other four failures are not explained by missing input commands:**

- Connection line 27: the first worker timed out waiting for the seed document’s `pageshow`, before any Ox assertion. The other three connection tests passed, including actual stream recovery and clock-driven timeout.
- Navigation line 65: the test waiting for the refused-session heading timed out; context teardown also timed out and Playwright killed the bridge. This case had passed all ten navigation-only runs. The full-suite trace does not establish why it stalled.
- Sidebar line 116: Playwright resolved the Active radio and tried `check()`, but its checked state did not change. This trace does not distinguish an input miss from application behavior.
- Sidebar line 495: Rename hung while locating the target for its first right-click; no mouse dispatch was logged. Teardown also timed out. Do not count this as a confirmed right-click rejection.

JSON report, protocol log and per-test artifacts: `.state/ios/go/all-specs/{results.json,results.log,test-results/}`. This run used disposable device `DB5059D9-7DE0-4009-BDCC-4C31992EB4C2`. Spec-level retries were disabled; ordinary Playwright actionability polling still took place within each attempt.

Normal lane (iOS opt-in unset): `make test-web` passed lint/typecheck, 119 unit tests, 78 desktop/phone Playwright tests with 10 existing skips in 22.0 s. `make test-go` passed. In the independent module, `go vet ./...` and `go test -race ./...` passed.

**Evidence:** `tools/playwright-ios/probe.mjs`, `tools/playwright-ios/calibrate_test.go`; local `.state/ios/go/{probe-1,probe-2,probe-3,probe-4,probe-5,nav-ten,default-web,root-go}.log`, `.state/ios/go/nav-ten.json`. Build SHA-256 `5c66060944f78d99028afbe89322397a200911ff5971c9d139835791cacb21bb`. For the original 66-contact stress test, raw inspector experiments, double-click diagnosis and broader suite inventory, see the [historical Python measurements](ios-simulator-safari-python.md), through commit `14b9b529`. Those results were not rerun or relabeled as Go results.
