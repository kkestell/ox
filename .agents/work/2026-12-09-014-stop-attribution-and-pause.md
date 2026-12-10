# Stop attribution and pause

## Plan

`.agents/plans/2026-12-09-012-stop-attribution-and-pause.md`

## Summary

A user Stop of active work pauses the session across parking and daemon restarts. A parent cannot restart it by sending a message; reports and drop notices wait. A harness abort without an Ox Stop is reported as an interruption of unknown cause, both in the parent’s report and in `read_session`.

## Departures from the plan

- The web client offers Resume for every paused session, not only for families. It uses the archived composer’s existing overlay and CSS: one Resume button over the dimmed composer. Resume does not send a prompt or discard the draft. If the session is also archived, Unarchive comes first.
- The first result or last interrupt callback closes the Stop window. An old callback cannot clear a later Stop. A normally completed turn still reports its reply.
- A paused creator of a top-level session also keeps a notice that its first message was dropped. As with reports, pending notices are held in memory; only the pause itself is durable.

## Checks run

- `make test-go` — passed, including race detection. Corrected two impossible waits: a new child’s first prompt predates its publication, and a stopped parent cannot receive a report before Resume.
- `make test-web` — lint and type checks passed; 235 unit tests passed, 167 browser checks passed, 17 platform-specific skips. Fixed a partial Settings locator and made a synthetic long press wait until the resumed composer was editable. Original traces: `.state/verification/stop/{pairing-phone,stop-desktop}-trace.zip`.
- The live-harness interrupt assertions were updated; `make test-live` was not run.

## Manual verification

- `make screenshots ONLY=paused` — inspected desktop and phone in light and dark. Captures: `.state/screenshots/paused/`. The overlay is checked visually; the Stop/Resume browser test checks the user's draft and which RPCs are sent.
- On the shared `Ox` Simulator, serve `scripts/screenshots.py serve paused` and run the relay command it prints with the current client build. Open `http://127.0.0.1:<port>/#Sv3kD7mQa2x` using `xcrun simctl openurl`. The capture from `xcrun simctl io <UDID> screenshot .state/screenshots/paused/ios-safari-dark.png` shows the shared overlay. A physical `axe tap` on Resume restored the composer; the fixture received `session/resume` and no `session/send`.
