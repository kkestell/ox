# Show subscription usage under the composer

## Scope and coverage

Uncommitted changes on `show-subscription-usage` over base `309df70`
(`git merge-base origin/main HEAD`): `apple/Sources/OxKit/Wire.swift`,
`Transcript.swift`, `Store.swift`, `apple/Sources/Ox/ComposerView.swift`, and
`apple/Tests/OxKitTests/WireTests.swift`, `TranscriptTests.swift`. No plan; the
change was designed with the user, who approved the look, the colors, and the
pace thresholds. Requirement in scope: Subscription usage.

Ox.app now decodes oxd's `usage` update into `Update.usage([UsageWindow])`
instead of `.other`, keeps the latest windows on the session's `Transcript`, and
shows them on a line under the composer, refreshed each minute.

Coverage:

- Intent and Requirements: the line shows each window Claude reports with its
  use and time to reset (Subscription usage). The reading comes from history
  replay through the same `Transcript.apply`, so it survives parking, oxd
  restarts, and reconnects, which reload the snapshot. A passed reset shows
  `reset`. Draft sessions and Ur sessions get an empty list and a blank line of
  the same height.
- Ownership: the fact lives once, on the `Transcript` the `Store` owns, written
  only by `apply`; `Store.usage` reads it.
- Boundaries: `resets_at` comes from Go's `time.Unix(sec, 0)` as RFC 3339 with
  whole seconds and a zone offset, which the `.iso8601` decoder reads (the
  recorded fixture in `WireTests` decodes). Window intervals are unique per
  update (`windowSeconds` keys), so `ForEach` by `intervalSeconds` is stable.
- Construction: `Reading` is an enum whose `.current` case carries the fields
  valid only before the reset; `Pace?` is nil on pace.

Gaps: none material.

## Summary

No findings.

## Checks run

- `make mac-test`: passed (216 tests), run alone on the final tree by the
  implementer.
- `make ios`: passed.
- Look at Ox.app on Mac: screenshot of the dev Ox.app on a live Claude session
  shows `5h 24% 1h 37m · 7d 46% 3d 11h`, the 5h percentage blue (43 points
  under pace) and the 7d one uncolored (5 points under), right-aligned under the
  box.
- Look on iPhone (iPhone 17 Simulator, `hero.py`'s stand-in oxd with a `usage`
  entry added from a temporary script outside the repository): shows
  `5h 72% 2h 50m · 7d 3% 6d 9h`, the 5h percentage red (29 points over). Without
  a reading the box sits at the same height with a blank line under it.
- `apple/iOS/test.py E7E11B5F-A094-44A3-9597-E6BE71A4366C`: failed at
  `apple/iOS/Tests/PhoneUITests.swift:50`, run alone on the final tree by the
  implementer. The test fails while adding a workspace from the session list,
  before it reaches the composer. The change does not touch that path, so the
  failure predates it. Recorded as #336.

## Verdict

Ready to commit. No findings. The one failing check fails at a line the change
does not reach, recorded as #336.
