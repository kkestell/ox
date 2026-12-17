---
covers: >-
  Explanation of what keeps running when the web client closes: the processes
  that run sessions, pausing and parking, and what the menu bar's Quit stops.
does_not_belong:
  - >-
    Installing Ox, starting it with make run, and updating it, which
    docs/installation.md covers.
  - >-
    Steps for archiving, deleting, and organizing sessions, which docs/usage.md
    covers, and what each leaves on disk, which docs/storage.md covers.
  - >-
    Configuration fields, which docs/configuration.md covers.
  - >-
    Fixing startup and connection errors, which docs/troubleshooting.md covers.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# What keeps running when you leave

## The page and the work are separate

Closing the tab or switching apps on your phone leaves your agents running on
the Mac. `ox` serves the page; `oxd` owns the sessions and runs their harnesses.
Open Ox again, here or on
[another device](installation.md#reach-ox-from-another-device), to see the same
conversation. A permission request or question waits until someone answers it.

## Parking

Parking releases an unused harness after the
[configured idle time](configuration.md#fields). The session keeps its
transcript, settings and working copy. A running turn, a request waiting for
you, and some
[harness-specific background work](harness-support.md#parking-and-resuming) keep
it from parking.

A prompt starts a parked harness again. A message, child report or shell
completion can also wake it. **Stop** pauses the session you stopped; even if it
parks, only you can [resume it](usage.md#steer-or-stop-a-turn). Its children
continue independently.

## Shell commands

A command belongs to the session and can keep running after its turn ends or its
harness parks. [Processes](interface.md#processes) lets you stop one command on
its own. Stopping a turn stops the commands it launched. A command from an
earlier turn can finish while the session is paused; its result waits for you to
resume.

Archiving or deleting a session stops its commands and those of its children.
See [Session cleanup](storage.md#session-cleanup) for what stays on disk.

## Quit

**Quit** in the Mac menu bar stops both services. Ox asks all sessions to stop
in parallel and waits for their harnesses and shell processes to exit. If Ox is
still preparing a top-level session’s worktree, it finishes the checkout and
keeps the session, but drops the first prompt with the message `daemon is
shutting down`. A child that has not yet appeared in the sidebar is not kept. Ox
removes its newly created worktree and branch when that can be done without
losing work. A delete already under way finishes before Ox exits. If the delete
fails, any sessions it could not delete are left parked. A second **Quit** tells
the remaining processes to stop and exits without waiting.

Quit leaves a transcript notice when it stops a harness that is running a turn,
holding queued input, waiting for your answer, or running a background task.

After a [restart](installation.md#stop-and-start-ox), sessions are parked. Their
transcripts, pauses and archive status survive. Queued follow-ups and a **Stop
and send** replacement awaiting handoff survive closing the page, but are
discarded when `oxd` exits.
