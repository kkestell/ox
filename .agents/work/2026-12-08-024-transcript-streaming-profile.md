# Profile a long, fast-streaming transcript

## Plan

[Transcript streaming profile](../plans/2026-12-08-024-transcript-streaming-profile.md)

## Summary

`make profile-transcript` delivers a deterministic stream to the production web
client through the existing stand-in and relay. A second build records actual
React scheduler commit intervals. All four browser/build combinations passed
validation. The [initial profile](../../docs/dev/web-ui/milestones/3-transcript.md#initial-profile)
records the measurements and their limits. No immediate structural concern was
identified; production client code is unchanged.

This log was reconstructed during review from the implementation session's
report, staged changes, and retained run artifacts.

## Checks run

- `make profile-transcript` — four validated samples, with 240 acknowledged
  fragments and seven pre-final checkpoints per sample. Final run log:
  `/tmp/ox-profile-final.log`.
- `make test-web` — lint and type checking, 152 unit tests, and 82 Playwright
  tests passed (10 platform skips). Log: `/tmp/ox-profile-test-web.log`.
- `make format-docs` and `git diff --check` — passed.
- Temporarily removing validation and summary behavior caused 23 of the 24
  benchmark unit tests to fail; a separate mutation caused the remaining
  unsupported-metric case to fail. Logs: `/tmp/ox-profile-unit-negative.log`
  and `/tmp/ox-profile-unsupported.log`.
- The desktop production benchmark failed when the page instrument omitted
  fragment arrivals, and separately when it suppressed pre-final checkpoints.
  Both runs retained diagnostics rather than publishing a successful result.
  Logs: `/tmp/ox-profile-no-arrivals.log` and
  `/tmp/ox-profile-no-checkpoints.log`. All fault injections were removed
  before the final run.

## Manual verification

Run `make profile-transcript` and inspect `.state/transcript-profile/`. Each
project directory contains `result.json` with raw samples and the validated
summary, and `transcript.png`. The implementation session inspected both the
1440×900 desktop production and 402×778 phone production screenshots: the
final checkpoint remained in view at the bottom. No phone layout change was
made.
