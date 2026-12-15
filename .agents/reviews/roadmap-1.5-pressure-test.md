# Milestone 1.5 pressure test

Reviewed [the roadmap](../../docs/roadmap-1.5.md) against the code at `663b2bd`, [Milestone 1](../../docs/roadmap.md) and [Milestone 2](../../docs/roadmap-2.md). Line references are to the draft under review, which was not committed. The roadmap has since been revised to address every finding.

**Verdict: keep the architecture, scope and task order. Fix five things in the text before planning.** The central claim holds: the directory, lock and exit record are enough to rebuild the list, and nothing Milestone 2 needs is being deleted. The problems are gates that can pass without testing anything, one gate placed before it can be met, and one instruction that produces a busy loop if followed literally.

## Fix before planning

### 1. Task 4's backlog instruction can spin the holder (lines 223–227)

"Let later connections wait in the socket backlog" is safe only if the holder also stops polling the listener. `crates/ur-hold/src/serve.rs:337` polls it on every turn. Today that is harmless because `accept` empties the backlog each time. With a connection left queued, `poll` returns immediately, forever.

Reproduced in a scratch copy by accepting only when no writer is connected and changing nothing else. With one idle connection the holder used no measurable CPU. With a second one queued it used 3.07 s of CPU in 3 s. All 19 existing holder tests passed, and so did a check that the second connection's input arrives after the first disconnects. None of Task 4's gates would catch it.

Say that the holder polls the listener only while it has no input connection. Gate it on the mechanism: with a connection active, the poll set excludes the listener.

### 2. Renaming a test silently disables its `make` target (Tasks 1, 2)

Four targets select one test with `--exact` (`Makefile:28,33,72,75`). Cargo exits 0 when the name matches nothing. Checked with an invented name: `0 passed; 7 filtered out`, exit 0.

Task 1 invites the rename. `installed_upgrades_keep_three_holders` will no longer keep three holders, and `restarts_hang_without_adoption` will no longer hang. Miss one Makefile line and `make test-upgrade` reports success without installing anything. A launchd restart check split into its own ignored test (lines 152–153) would likewise never run unless the Makefile names it.

Require each of these targets to fail unless exactly one test ran. State that `make test-upgrade` runs the launchd restart check.

### 3. Task 2 can't show an absent row being dropped (lines 182–183)

Task 2 runs while SQLite is still there. `store.rs` never deletes a holder row, so a restarted daemon lists everything it ever knew. Checked with the current `urd`: an exited holder whose directory was gone still appeared after a restart.

Move "drops absent rows" to Task 3, where a restart makes ended rows disappear on its own. In Task 2, cover it with a unit test of the snapshot replacement.

### 4. The milestone gate fails on the installation Task 1 leaves behind (lines 102–105, 243–247)

Task 1's live run restores an ordinary build that speaks protocol 1. Task 3 bumps the protocol. At the milestone gate, `Fixture::prepare` (`crates/ur/tests/upgrade/install.rs:270`) connects to that installed daemon with the new protocol version, before `first_install` reaches its own uninstall. The daemon refuses and the test panics with `handshake refused`. Found by reading, not run. A protocol 1 build is installed and running on this Mac now.

The Compatibility section mentions uninstalling, but the gate doesn't. Make `make uninstall`, with permission, the first live step of the milestone gate. It runs the installed binary and needs no handshake.

### 5. Decide what a failed drain looks like (lines 75–76, 216–217)

"A reader error isn't a successful drain" protects the directory but not the row. Today `drain` logs the error and returns, leaving the row as it was. Checked with a malformed `exit` file and a free lock: the watch still said Running, for a holder that was dead. The malformed-holder gate passes anyway because the healthy holders are served.

Suggested rule, with no new status: if the lock is free, report Lost and keep the directory. If it is held, leave the row Running, since Stop still works, and log that its output is no longer being read. Add the malformed `exit` case to the Task 3 gate, separately from the unknown-version case, which never gets a row.

## Tighten the gates

- **Offline exit (lines 128–129, 157).** A new daemon adopts every directory as Running, then drains it. Of 60 starts with an already exited holder, 57 initial snapshots said exited and 3 said running. Accept either, then require the exit on the same watch. Asserting exit in the snapshot itself would be flaky.
- **Skipped adoption (lines 133–136, 161).** An empty list also results from looking in the wrong root. Use one helper for both builds, and confirm through `Holder::status` that the ticker is running when the snapshot is taken.
- **Input order (line 233).** One short command can't catch a holder that drops unread bytes when a writer disconnects. `close_drains_more_than_one_input_buffer` covers that today and goes away with `close`. Keep its 300,000 bytes: write them, disconnect, write a marker on a new connection and require all of it in order.
- **Stalled client (line 37).** The table promises that other clients progress and Stop works when a client stops reading. No task gates it and no daemon test covers it. Have one client send `list_clients` without reading until its writes block, then start and stop a holder from another.
- **Broken `setsid` (lines 165–167).** Check the original PIDs before sending `exit 7`. Otherwise the control fails on a refused connection, which is the wrong reason.

## Small corrections

- `crates/ur-hold/src/lib.rs:11` names `docs/roadmap.md` as the holder format specification, but that file is now a historical record. Task 4 changes the format and Milestone 2 will change it again. Move the specification into the `ur-hold` crate documentation in Task 4.
- Two tests use version `2` as the unknown version (`crates/ur-hold/src/holder.rs:183`, `crates/urd/tests/holders.rs:124`). After the bump, 2 is the known version. Pick one that won't be reached, and keep the v1 fixture as a rejected format.
- `Holders::track` removes a holder's directory if its ID is already listed as ended (`crates/urd/src/holders.rs:133–138`). That branch finished deletions recorded in SQLite. Without SQLite only an ID collision can reach it, and it would delete a live holder's directory. Remove it in Task 3. Keep the ID exclusion in `start`.

## Checked and left alone

- Starting from the oldest retained segment is safe. Only the daemon removes segments, oldest first, and the latest always stays. The follower already fails if bytes before the recorded end are missing, so `Store::finish`'s offset check needs no replacement.
- A daemon killed while deleting a directory leaves a `.start-` directory that the next one clears. This doesn't depend on SQLite.
- A daemon that stops between removing a directory and announcing the exit loses that result. The draft accepts this. Keep the order: tests rely on the directory being gone once the exit is announced.
- Adopted rows will be in ID order, not start order. The draft accepts this too. Stop captures the holder ID, not the row position.

## Verification limits

Ran the holder suite with the Task 4 change in a scratch copy, the Cargo filter check, and the current debug `urd` against fixture directories in private roots. The CPU figure is from a debug build. Everything else is from reading source. Not run: `make lint`, `make test`, `make test-load`, the window test or any installed test. The installed app was not touched.
