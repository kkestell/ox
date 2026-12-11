---
covers: >-
  Running the web client's performance checks, choosing budget checks or
  transcript profiling, preparing the environment, and interpreting results
  and diagnostics.
does_not_belong:
  - >-
    Scenes and screenshot capture, which docs/dev/documentation.md covers.
  - >-
    The web client's design, which docs/dev/web-client.md covers.
  - >-
    Measured results, calibration runs, and figures from any one machine or
    run.
  - >-
    Performance budget values, which cmd/ox/web/bench/report.ts holds.
  - >-
    The list of make targets, which CONTRIBUTING.md covers.
---

# Web performance

Use budget checks to detect regressions in common interactions, and transcript
profiling to diagnose slow reply rendering. Both drive the client through `ox`
against the [stand-in daemon](documentation.md#the-stand-in-oxd).

## Checking performance budgets

`make profile-web` checks the production web client against its interaction
budgets on the Mac, in Playwright's headless Chromium and then in installed
Safari through `safaridriver`. Before running it, turn on Safari's Settings →
Developer → Allow remote automation, and keep the Mac awake, otherwise idle, and
the Safari window visible.

It drives the client at a desktop viewport three times in each browser for each
interaction:

| Scenario | Interaction                                                             |
| -------- | ----------------------------------------------------------------------- |
| Session  | Open a long session from a short chat.                                  |
| Stream   | Follow a fast streamed Markdown reply.                                  |
| Scroll   | Scroll up through the long history until an unmounted passage shows.    |
| Sidebar  | Show many parked sessions in Workspaces from an empty Archived section. |
| Files    | Expand a large folder.                                                  |

Chromium measures the main thread's CPU time, per interaction or per fragment
and scroll step; Safari measures time to the content's second frame, and the
95th-percentile frame interval while streaming and scrolling. A sample counts
only when it reaches the content it waits for. In Safari, an empty page must
also keep a steady frame rate before and after each sample, or the machine is
too busy to measure.

The command fails when a median of three samples is over its budget, or a sample
is invalid. The [budgets](../../cmd/ox/web/bench/report.ts) detect regressions
on the reference Mac. Each run replaces `.state/web-profile/` with every sample
and its verdict, or a failure's diagnostics.

## Profiling long transcripts

`make profile-transcript` measures how the client streams a long reply at the
end of a long transcript, in Chromium and Playwright's WebKit, each in the
production build and in a React profiling build that records the duration of
each commit. It sets no budget: it records frame intervals, long tasks, and
Chromium's CPU counters as evidence for diagnosis. Each run replaces
`.state/transcript-profile/` with each pass's `result.json` and a screenshot, or
a failure's diagnostics and trace.
