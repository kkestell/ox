# 7. Performance

Measuring and tuning the finished client.

**Scenes:** none.

## Rules

- Measure on the Mac and on a real iPhone: switching sessions, streaming a long
  reply, scrolling a long transcript, a large sidebar, and a large file tree.
- Set budgets from those measurements, then tune until each is met.
- The `web-modules` tag holds an earlier benchmark harness in
  `cmd/ox/web/bench`, which this milestone may revive or replace.

## Decisions made during the build

- Measurements run on the Mac, with no physical iPhone. Chromium matters most
  and Safari second; Safari's numbers stand for both macOS and iOS.
