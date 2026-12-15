# Roadmap

## Milestone 1.5: keep the process, retire the counter history

[Milestone 1](roadmap.md) proved that we can replace Ur on a Mac without
killing a process it started. It also built a service that stores every byte a
test counter prints and replays it to any number of clients from any offset.
We need the first result. We don't need the second service.

Before [Milestone 2](roadmap-2.md), leave a working installation that can
start, list, adopt and stop holders. The same child must survive an install
and still respond to input. No part of that demonstration should need a
database, an output subscription or a client that remembers a byte position.

Milestone 1 remains the record of what we tested. This document replaces its
counter-specific requirements going forward.

### Scope

- Keep `ur-ticker` as a fixture and the window as a small process monitor.
- Remove the permanent counter archive, its wire protocol and the tail viewer.
- Simplify the tests before removing the behavior they currently depend on.
- Keep the real installer, signing, launch agent and recovery procedure.
- Don't implement Pi, sessions, a conversation database or the planned
  upgrade handoff here. Don't write a new supervisor to replace a working one.

### What still has to work

| Event | Required result |
| --- | --- |
| Close the window | The daemon, holders and children continue. Reopen to see current status. |
| Replace the daemon with a compatible build | It finds published live holders, follows their output and can stop them. Holder and child PIDs don't change. |
| Output arrives while the daemon is away | The holder retains it. A reader with a known offset can pick up from there. |
| A child exits | Finish draining, distinguish its exit from a lost holder and clean up the directory. |
| A holder disappears | Don't claim the child exited. Never signal a saved PID. |
| A second daemon starts | At most one owns the socket and state. The incumbent keeps serving. |
| A client or child stops reading | Other holders and clients can still make progress. Stop still works. |

We don't need an exact history of counters, a stable order across restarts,
proof of every tick after a crash or recovery of a start interrupted at an
arbitrary instruction. Run installation checks with already published holders.
Keep the existing lock and rename for publication and the cleanup of abandoned
starts. Don't add a launch transaction. Leave the daemon lock's current wait
alone. We need exclusion, not a new takeover policy.

### Decisions

**One copy of temporary output.** Today the path is:

```text
child → holder segments → urd → SQLite output rows → subscription → client tail
```

After this milestone:

```text
child → holder segments → urd drains and discards counter bytes
        holder status   → urd watch → client
```

Keep `ur-hold`'s segments, absolute offsets, control notifications, follower,
exit record and removal of consumed segments. Those make it possible to read
from a known position after an outage. The cost we want to remove is the
*second* copy and the machinery to serve it forever.

**No counter database.** The published directory, lock and exit record already
say whether a holder is running, exited or lost. `urd` builds its list from
those directories and watches new starts. Keep ended entries in memory for
the life of that daemon. After cleanup and restart it's fine for them to be
gone. Don't replace SQLite with a file, a log or another persistent index.

A new daemon draining a counter starts at the oldest retained segment, not
necessarily byte zero. Reading part of that segment again is harmless: nobody
stores or displays those bytes. Keep removing closed segments after reading
them. Never delete the current segment. On exit consume through the recorded
end before removing the directory, then announce the exit.

A reader error isn't a successful drain. Log it and keep the directory. If the
holder's lock is free, report the holder lost. If the lock is held, leave the
row running: Stop still works, but nothing is reading the output.

Milestone 2 will use SQLite for **conversations**. Its adapter will consume
stdout instead of discarding it and will supply a known offset on a planned
handoff. Don't generalize the counter drain into a framework for that future
adapter.

**One status watch.** Keep the handshake, request IDs, errors, `list_clients`,
`watch_holders`, `start_holder` and `stop_holder`. A row needs the holder ID,
holder and child PIDs, build and status. The child exit result remains useful.
The holder's final byte offset belongs to the reader, not the window.

The client replaces its list from the initial watch response on each connection,
then applies changes by holder ID. No subscription per row. No attempt to
reconstruct a missed sequence of states. Keep the existing connection and
registration handling, build identifiers, Start and Stop. Don't redesign a
window we're about to replace.

**Input.** One writer at a time is enough. Closing a connection to `in` must
not give the child EOF: the next daemon needs to write to the same child.
Keep input bounded and nonblocking. The only production lifecycle operation
we need on `ctl` besides following output is Stop. The separate `close` command
and its flush rules exist for the holder tests, not for an Ur client.

**Compatibility.** An install is not a promise to read that development
format forever. Keep version checks. Do not silently reinterpret old files.
For this transition, stop the test counters and use fresh roots. Leave old
`ur.db` files alone. No importer. No automatic deletion of someone else's
state. If the installed client speaks the old protocol, use the old build's
uninstall procedure before testing the new one, with permission.

Once there are real conversations, compatibility of saved history and live
handoff are separate decisions. A build that cannot adopt a live session must
refuse the upgrade before replacement and explain that the session needs to
end first. That is a Milestone 2 installer concern, not a reason to implement
multiple holder readers now.

### Tasks

Run in order. Each task leaves the workspace working and is one plan, work
and review cycle. Follow [the project checks](../AGENTS.md). Use private roots.
No live installation without permission. Changing a historical gate here does
not by itself change the repository's check instructions.

#### 1. Prove adoption without reading the archive

Change the restart scenario in `crates/urd/tests/holders.rs` and the installed
check in `crates/ur/tests/upgrade.rs` first. The replacement tests must pass
against the existing implementation before any production behavior goes away.

Replace the randomized twenty-restart scenario with one controlled replacement.
Start two holders. Wait for publication. Stop `urd`, have one child exit while
it's away and leave the other running. Start a new daemon on the same roots.
Check its watch, not just the holder directories. Both holders must be in the
initial response. The one that exited may still be listed as running there,
because the daemon drains it first. Its exit must then follow on the same watch.
Exercise the survivor through the replacement. Keep a separate check that a
killed daemon leaves a socket the next daemon can replace.

For the skipped-adoption check, start a ticker directly with `ur_hold::Starter`
in private roots before launching `urd`. Check for it in the initial snapshot.
A row from the old database could make a known ticker appear to be adopted
even if the new daemon never opened its directory. This one has no such row.
Use the same helper for both builds and confirm from the holder's own status
that the ticker is running. Otherwise an empty list could mean the wrong root.

Use the ticker's existing `exit 7` input as a probe. After the new daemon's
handshake, write it to the original holder. Require **that daemon's watch** to
report the original child exiting with code 7. An old PID in a list, a cached
tick or a direct read from the holder cannot by itself pass this test. Use a
second live child in the installed check to exercise Stop through `urd`.

Keep a direct `ur-hold` test of retaining output across a reader's absence:
detach at a known offset, write a marker spanning a segment boundary, reattach
and read it back. Don't ask SQLite or the window to prove the same property.

Reduce the signed scenario to a first install and one replacement. Retain the
checks for the actual loaded binaries, new daemon and client, original live
pairs, a fresh holder from the new build, cleanup and restoration. Keep the
separate `setsid` negative control. Check that the original processes are alive
before sending them input, so the control fails for the right reason. Don't
rebuild three times to test a line counter. Test launchd's restart after
`SIGKILL` separately from live handoff; it need only bring the daemon back.
`make test-upgrade` still runs it.

Several `make` targets select one test by its exact name, and Cargo succeeds
when no test matches. Make each of them fail unless its tests actually ran.
Do this before renaming any.

Gate:

- the replacement daemon lists the same live pair, reports the offline exit,
  observes the new `exit 7` result and removes finished directories
- the holder test reads the exact marker from the saved offset, including
  bytes produced without a reader
- the ordinary daemon lists the independently started ticker; the build that
  skips adoption omits it. Update `make test-skip-adoption` and its description
  in `AGENTS.md` together to check that difference directly, not the text of a
  timeout panic. Run the old control before replacing it
- the installed test needs no `Subscribe`, output comparison or SQL query.
  The broken `setsid` build still fails because the original processes died,
  not because the test failed to install or connect
- `make test-client-window`, `make test-skip-adoption`, `make test-upgrade` and
  `make test-skip-setsid` each fail if a test they name doesn't exist

#### 2. Remove the tail viewer

Remove `crates/ur/src/client/tail.rs`, the subscription map and replay logic
in `client/watch.rs`, and the output rows and related copy in the window.
Keep the monitor usable. Don't add a different preview, counter parser or
progress protocol. Update the headless and native window tests, including
any helper that subscribes to compute its expected display.

Gate:

- a client issues one watch and no output requests, even with several holders
- Start and Stop still affect the intended holder. An ended status needs no
  trailing bytes before it can be displayed
- hold `urd` down through a failed connection, then restart it. The window
  shows the replacement's list and doesn't repeat commands
- a unit test shows that a new snapshot drops rows it doesn't contain. The
  daemon can't produce one yet: until Task 3 its database keeps every row
- `make test-client-window` shows status and controls before and after the
  restart. Inspect its screenshots. Keep the registration and transport tests

#### 3. Delete the byte service and counter store

With no consumers left, remove `Subscribe`, `Output`, the base64 codec and
subscription workers from `ur-protocol` and `urd`. Remove `stored` and the
wire copy of the final offset. Bump the client protocol version and update
its examples, fixtures and mismatch tests. Don't keep a compatibility mode
for the discarded monitor.

Remove `crates/urd/src/store.rs` and the counter-specific database plumbing
in `main.rs` and `holders.rs`. Drop unused dependencies, flags and test
helpers. Replace remaining SQL assertions in daemon tests with observable
status or directory checks where the behavior still matters. Remove the
installed fixture's assumption that a running daemon has created `ur.db`;
keep its checks for isolated roots. Keep the standard paths
and permissions. Don't touch an existing database.

Use the existing directory scan, status checks and one drain per live holder.
Expose the first retained position from `ur-hold` if needed; don't teach
`urd` to parse segment filenames. Remove locks and wakeups whose only job was
ordering database writes or feeding subscribers. Keep the synchronization
needed for publication, the status watch and shutdown.

Remove the branch in `Holders::track` that deletes the directory of a holder
already listed as ended. It finished deletions recorded in SQLite. Without
SQLite only a reused ID could reach it, and the directory would belong to a
live holder. Keep rejecting listed IDs when starting a holder.

Gate:

- start on fresh roots, run counters, replace the daemon and stop them. No
  counter database appears. An existing sentinel `ur.db` is unchanged
- with small segments, wait for the first segment to be removed, then restart.
  Adoption succeeds without `out-0`, closed segments continue to disappear
  and the current segment remains readable
- the watch reports normal exit and holder loss distinctly. A stopped child
  leaves no directory. After a restart the window drops the ended row
- a directory the daemon can't open stays on disk and out of the list. A holder
  with a free lock and a malformed `exit` is reported lost and its directory
  stays. Neither prevents serving healthy holders
- one client sends requests without reading replies until its writes block.
  Another can still start and stop a holder
- the replacement, skipped-adoption and client checks from Tasks 1 and 2 pass
  without raw output messages, a second archive or a test-only store

#### 4. Narrow the holder input path

In `crates/ur-hold/src/serve.rs`, service one input connection at a time. Let
later connections wait in the socket backlog. Poll the listener only while no
input connection is open: a queued connection keeps it readable, and the holder
would spin. Read a connection to its end before accepting the next. Remove the
multi-writer merge, `Holder::close_input`, `close` control command and special
drain-on-close state. Keep the existing output watcher and Stop paths: the
daemon may need to send Stop while its follower is connected. Don't change the
process model.

Removing `close` changes the holder interface. Bump the holder version. Add a
fixture for the new version and keep the old one as an example of a rejected
format. Tests of an unknown version currently use 2; pick a number we won't
reach. Describe the new format in the `ur-hold` crate documentation, which
currently points to the Milestone 1 roadmap. Leave that record unchanged.

Gate:

- with an input connection open, the holder doesn't poll the listener. Check
  the set of polled descriptors, not CPU time
- write more than the holder and socket can buffer, disconnect, then write a
  marker on a new connection. Every byte reaches the same child in order
  without an intervening EOF
- a child that doesn't read stdin can still produce output and be stopped
- a lone write still wakes a follower. Exit still includes the final output,
  and a descendant holding the pipe open can't prevent cleanup indefinitely
- the holder still leaves the daemon's process group and doesn't inherit the
  daemon lock. Unknown format versions are rejected without deleting them

### Milestone gate

Run `make lint`, `make test` and the applicable project checks. On the Mac,
run `make test-client-window` and inspect the screenshots.

The installed checks need permission, the signing identity and no user holders.
Run `make uninstall` first. Task 1 leaves a build that speaks the old protocol,
and the updated test can't complete a handshake with it. Then run
`make test-upgrade` and `make test-skip-setsid` separately. Keep the private
roots, recovery command, ordinary installation restoration and failure
diagnostics.

The result is a smaller working stack. Install a new build, see the same
running children, interact with them and stop them. The first reason to store
history again should be that someone had a conversation worth keeping.
