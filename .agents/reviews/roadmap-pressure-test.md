# Milestone 1 pressure test

Target: [docs/roadmap.md](../../docs/roadmap.md). Host: macOS 27.2.1 (26B131), APFS.

Confidence labels: **verified** (run or read on this Mac, or primary documentation), **likely** (concrete failure
path supported by secondary sources or depending on an implementation choice), **speculative** (plausible, no
evidence gathered).

Evidence sources used throughout:

- [roadmap-experiments.md](roadmap-experiments.md): launchd stop/kill/bootout with `setsid` children, kickstart of
  an unknown label, `RENAME_SWAP` on `.app` directories. Not repeated here.
- `SMAppService.h` in the installed SDK
  (`MacOSX.sdk/System/Library/Frameworks/ServiceManagement.framework/Headers/SMAppService.h`).
- `launchd.plist(5)`, `launchctl(1)` on this Mac; `launchctl print gui/501/<label>` for agents already loaded
  here (read-only).
- Local scratch tests of `flock`, socket bind-then-rename, and `sun_path` length.
- The author's Hypercube holder (`~/src/hypercube/internal/hold/`), which the holder directory design ports.

No SMAppService registration was performed: it posts a system notification and writes Background Task
Management records that reports say are only cleared by `sfltool resetbtm`. Findings 1 and 2 say what that
leaves open.

## Findings, most severe first

### 1. A rebuilt `oxd` signed with a local certificate will probably not spawn after `kickstart -k`

**Sections:** Signing; Bundle; Install step 4; Task 5.

**Failure.** launchd attaches a launch constraint (LWCR) to each SMAppService job at registration. On this Mac
the constraint for Developer ID apps is `signing-identifier` + `team-identifier` + `validation-category`
(seen on `com.docker.helper`, `io.tailscale.ipn.macsys.login-item-helper`, `com.ollama.ollama`, all
`managed_by = com.apple.xpc.ServiceManagement`). A self-signed certificate has no team identifier
(`TeamIdentifier=not set` on `Hypercube.app`, signed with "Hypercube Local Signing"). Three independent project
reports say that for team-less signatures the constraint pins the build's cdhash (`reqs.cdhash $in [<old>]`),
so after an update `kickstart -k` kills the old agent and the new one fails with `last exit code = 78:
EX_CONFIG`, `job state = spawn failed`, `needs LWCR update`, while `SMAppService.status` still reads enabled.
Under the roadmap's flow that is: old `oxd` killed, no `oxd` until someone re-registers, and the client's
"register when not registered" check does nothing because the status is enabled.

Separately, the SDK header states: "If an app updates either the plist or the executable for a LaunchAgent or
LaunchDaemon, the SMAppService must be re-registered or it may not launch. It is recommended to also call
unregister before re-registering if the executable has been changed." The plan never re-registers.

The Signing decision's claim holds for the designated requirement (`identifier "…" and certificate leaf =
H"…"`, stable across rebuilds, which is what TCC keys on). It does not follow that launchd's constraint is
stable.

**Confidence.** LWCR on SMAppService jobs and its team-based form: verified (`launchctl print`). Header
requirement: verified. cdhash pinning for team-less signatures: likely
([clamshell #95](https://github.com/frindle/clamshell/issues/95),
[Foldover #143](https://github.com/L-K-M/Foldover/pull/143),
[zoes #666](https://github.com/mingo023/zoes/issues/666)); not reproduced here. A same-team re-signed build
needing no new approval is reported in [VPN-Bypass #242](https://github.com/GeiserX/VPN-Bypass/pull/242).

**Change.** Decide the registration and signing route from a spike (finding 2), not in Task 5. The options and
their costs:

- **Team-ID identity + SMAppService.** Sign with the "Apple Development: … (6L982G8A2Z)" identity already valid
  in the login keychain. Expected to give a team-based constraint that survives rebuilds (form verified only for
  Developer ID; not for Apple Development certificates). Certificate expires yearly. Still re-register per the
  header.
- **Local certificate + SMAppService, re-register on every install.** Run from the new bundle:
  `unregister(completionHandler:)`, wait for the old `oxd` to exit, `register()` with retries. Reports say
  `register` right after `unregister` can fail with "Operation not permitted" for about 500 ms
  ([Apple forum 768592](https://developer.apple.com/forums/thread/768592)). `unregister` kills `oxd`; holder
  survival through it is untested. May post "Background Items Added" each install (not verified).
- **Plain `~/Library/LaunchAgents` plist with `bootout`/`bootstrap`.** This is what Go Ox and Hypercube use on
  this Mac and what roadmap-experiments.md tested. SMAppService moves to the milestone that ships a
  distributable bundle. Cost: absolute program path in the plist, and launchd 27.2 also attaches a "managed
  LWCR" to legacy agents (`com.valvesoftware.steamclean`, `local.cargo-sweep` here), so the cdhash question
  needs the same check. Go Ox sidesteps it by launching `/bin/zsh -l -i -c exec …/oxd`.

Whichever is chosen, replace "registers the launch agent when it is not registered" with a rule keyed on the
installed build, and replace install step 4 with the sequence the route requires.

### 2. Every unproven platform assumption is deferred to the last task

**Sections:** Tasks (ordering); Task 5.

**Failure.** Tasks 1–4 build the holder, daemon, and client on assumptions only Task 5 exercises: that a
re-signed, swapped bundle's agent spawns (finding 1), that BTM keeps one enabled entry across swaps, that
holders survive whatever restart sequence finding 1 forces (`unregister` rather than `kickstart`), that launchd
resolves `BundleProgram` to the new bundle after the old one is deleted. If any fails, the fix changes
decisions made in Tasks 1–3 (how `oxd` hands off, what the lock does, what the plist says).

**Confidence.** Verified from the roadmap's task order. roadmap-experiments.md covers a plain agent only and
says "Not tested: an SMAppService-registered agent."

**Change.** Add Task 0, a spike with stub binaries and the real install flow: a bundle whose `oxd` writes its
build identifier and PID to a file and starts one `setsid` sleeper; `make install` three times. Record for each
run: the job's `LWCR` block and `properties` from `launchctl print`, whether the new `oxd` spawned, the
sleeper's PID, `SMAppService.status`, whether a notification appeared, and a second forced respawn
(`launchctl kill SIGKILL`) after the old bundle is removed. Once: log out and in, and confirm `oxd` starts.
Gate: the route chosen in finding 1 passes all of these; the roadmap's Bundle, Signing, and Install sections are
rewritten to match before Task 1 starts. The spike registers a login item, so it runs in a session the author
approves.

### 3. The handoff rule turns any overlap into a 10-second outage

**Sections:** One daemon; Stopping `oxd`; Task 2 gate.

**Failure.** "A second `oxd` started while the lock is held exits with an error." Every job on this Mac shows
`minimum runtime = 10`, and `launchd.plist(5)` says "jobs will not be spawned more than once every 10 seconds."
If the new `oxd` starts while the old one is still flushing (the header says of `unregister`: "The unregister
call will not wait for the service to be reaped"; a developer's `oxd` from the build directory does the
same), the new one exits and launchd holds the respawn
for the throttle interval. Output is safe on disk, but clients see no daemon for 10 s and `make test-upgrade`
races it.

**Confidence.** Throttle and header text: verified. Whether overlap occurs: depends on the route from finding 1;
none with plain `kickstart -k`, which waits for the old process.

**Change.** The second `oxd` waits for the lock with a bound longer than launchd's exit timeout (5 s here), and
exits with an error only when the bound passes. Task 2 gate: a second `oxd` started while the first runs does
not serve; when the first exits within the bound, the second is serving within a stated time.

### 4. Task 5's negative control cannot fail

**Sections:** Task 5 gate.

**Failure.** "`make test-upgrade` must fail against an install variant that stops `oxd`'s process group."
launchd already kills the job's process group on every stop (`launchd.plist(5)`, `AbandonProcessGroup`), and
`setsid` holders survive it; that is the design. An install that also signals `oxd`'s group changes nothing, so
the test passes and the control proves nothing.

**Confidence.** Verified (roadmap-experiments.md: same-group child dead, `setsid` child alive under
`kickstart -k`).

**Change.** Make the control a holder that does not leave the group: `make test-upgrade` must fail when
`ox-hold` is started with a flag (or a test build) that skips the session change. Add a second control for the
other half: the test must fail when the installed bundle is not actually replaced (build identifier unchanged).

### 5. First install cannot complete

**Sections:** Install steps 3–5; Milestone gate ("from a clean checkout").

**Failure.** With no installed bundle the swap returns `ENOENT`; with no registered agent, `kickstart -k` exits
113 before step 5 opens the client that would register it. Both measured in roadmap-experiments.md. The same
113 occurs whenever the user has disabled the item in System Settings.

**Confidence.** Verified.

**Change.** Install branches on state: rename into an absent destination, swap otherwise; restart the agent
only if loaded; otherwise open the client and wait for the handshake. Task 5 gate adds a first-install case
(no bundle, no registration) that ends with `oxd` answering.

### 6. Holder start is not atomic, and `oxd` can be killed mid-start

**Sections:** Holder directory ("`version` … written first", "`lock` … for the holder's whole life", "A holder
that is not alive and has no `exit` record was lost").

**Failure.** The holder creates its own files after it starts. An upgrade kills `oxd` at an arbitrary moment.
If that falls between `oxd` spawning `ox-hold` and `ox-hold` taking its lock, the new `oxd` finds a directory
with no held lock and no `exit`, classifies it lost, and (per Draining) cleans it up, while the holder goes on
to start its child. Result: a running child nobody reads, in a directory that may be gone.

**Confidence.** Likely; the window is milliseconds, but it is inside the scenario the milestone exists to
prove, and the rule as written gives the wrong answer.

**Change.** State the start protocol in the Holder directory section, as Hypercube does it: the starter creates
the directory, opens and locks `lock`, binds `in`, and passes both descriptors to `ox-hold`; the starter sets
the new session at spawn. A directory whose lock is free is then dead by construction. Adoption defines three
answers for a directory: alive, exited, lost; and probes the lock before reading `exit` (the other order
misreports a holder that exits between the two checks). Add to Task 1's gate: a starter killed with `SIGKILL`
immediately after spawn leaves a holder that a later opener reports alive.

### 7. The directory has no control channel, but the design needs three controls

**Sections:** Holder directory; Draining output ("`oxd` tells the holder to discard"); Task 1 ("discard
segments, and stop the child").

**Failure.** The directory "is the whole interface" and `in` carries only stdin bytes. Nothing defines how
`oxd` tells the holder to discard, how it stops the child, or how it closes the child's stdin (a dropped `in`
connection cannot mean EOF, because `oxd` drops it on every restart). Task 1 must invent these, and whatever it
invents becomes format version 1. The obvious shortcut, `kill(child pid)` from the `child` file, signals a
recycled PID if the child has exited, and misses the child's descendants.

**Confidence.** Verified gap in the text. Hypercube resolves it as: discard by the reader unlinking closed
segments; stop by `SIGTERM` to the holder after a lock probe, the holder then closes stdin, waits 3 s, and
kills the child's own process group.

**Change.** Specify each in the roadmap: who unlinks segments (reader-side unlink needs no message); stop goes
through the holder, never by PID from `oxd`; the child runs in its own process group so stop reaches its
descendants; whether stdin EOF exists in version 1. Task 1 gate adds: stop ends a child that ignores `SIGTERM`
and a grandchild it started, and the exit record distinguishes a signal from an exit code.

### 8. Gate 3 tests graceful restarts; upgrades are not guaranteed graceful

**Sections:** Stopping `oxd`; Draining output; Task 3 gate.

**Failure.** Every job on this Mac reports `exit timeout = 5`: launchd sends `SIGKILL` 5 s after `SIGTERM`. A
slow flush, a crash, or `unregister` ("it will be killed") ends `oxd` without the shutdown path. "Restarts
`oxd` five times" passes with `SIGTERM` only, so the property that matters (commit, then discard; idempotent
exit handling; no gap or duplicate after a kill between any two steps) is never exercised.

**Confidence.** Exit timeout: verified. Gate weakness: verified from the text.

**Change.** State that `oxd` is correct under `SIGKILL` at any point and graceful shutdown is an optimization.
Gate 3: at least some restarts are `SIGKILL` at varied moments while holders print fast enough to keep drains
in flight; one holder is `SIGKILL`ed while `oxd` is down and is reported lost with its output up to the kill
stored; `oxd` exits within a stated bound under 5 s on `SIGTERM` with a client connected. Also fix the gate's
wording: "stops one holder … while `oxd` is down" names an operation the design does not have (only `oxd`
stops holders).

### 9. "The client is running from the new bundle and connected" is not observable

**Sections:** Protocol; Task 4 gate (second bullet); Task 5 gate; Milestone gate.

**Failure.** The handshake carries only `oxd`'s identity and no request lists clients, so `make test-upgrade`
cannot tell whether a client is connected or which build it is. After the swap, old and new clients have the
same executable path (roadmap-experiments.md: `_NSGetExecutablePath` returns the path that now holds the new
build), so a path check passes against the old process. Task 4's real-window bullet and the Login Items check
are visual; an agent can only assert them.

**Confidence.** Verified from the text and the experiment.

**Change.** The client sends its build identifier and PID in the handshake; add a "list clients" request. Task
5 asserts a client with the new identifier and a PID different from the old one is connected. Replace the Login
Items inspection with `SMAppService.status` printed by a client flag plus `launchctl print` (state running,
program in the installed bundle, no `spawn failed`). Name the remaining visual checks as the author's, not the
task's.

### 10. The build identifier does not change when nothing changed

**Sections:** Build identifier; Task 5 gate ("reports the new build identifier").

**Failure.** Cargo does not re-run a build script on a no-change build, so a second `make install` yields the
same commit, dirty flag, and build time, and the gate fails for a correct install. Forcing the script to run
every build relinks every binary that embeds the identifier (including the GPUI client) on each `make test`.
The cheapest way to get the gate green is to weaken the check.

**Confidence.** Verified (Cargo build-script rerun rules).

**Change.** `make install` generates the identifier and passes it in an environment variable the build script
declares with `rerun-if-env-changed`; other builds use a fixed development value. `make test-upgrade` asserts
the handshake returns exactly the identifier that install printed.

### 11. Socket paths overflow in temp-directory tests

**Sections:** Paths ("Tests run a complete stack in temporary directories"); Holder directory (`in`).

**Failure.** `sun_path` is 104 bytes on macOS; a 104-byte path fails to bind. `$TMPDIR` here is 49 bytes, a
temp directory name adds about 10, `/holders/` 9, `/in` 3, leaving 32 bytes for the holder ID. A hyphenated
UUID is 36. A long user name or relocated state directory does the same at run time.

**Confidence.** Verified (`sys/un.h`; local bind test: 103 succeeds, 104 fails).

**Change.** Fix the ID format in the roadmap (16 bytes or fewer), check the `in` path length at holder start
with a specific error, and keep tests under `$TMPDIR` so the real limit stays exercised.

### 12. Task 1's survival gate passes without leaving the process group

**Sections:** Task 1 gate ("a child keeps running after the process that started its holder exits").

**Failure.** Any child outlives a parent that exits normally. The threat is launchd killing the job's group.
A holder that never changes session passes this gate and dies on the first upgrade.

**Confidence.** Verified (roadmap-experiments.md, column b).

**Change.** The test kills the starter's process group with `SIGKILL` and asserts the holder's session ID
equals its own PID. Also require that the holder's standard streams are detached from the starter: a holder
that writes to an inherited pipe after the starter dies gets `EPIPE`.

### 13. A leaked lock descriptor hides a dead holder, and the lost test masks it

**Sections:** Holder directory (`lock`); Task 1 gate ("a holder killed with `SIGKILL` is reported as lost").

**Failure.** `flock` belongs to the open file description. If the child inherits the lock descriptor, the lock
stays held after the holder dies, for as long as the child or any descendant lives. With `ox-ticker` the child
dies on its next write to the broken pipe, so the gate passes a tick later; with a quiet harness the holder reads as
alive indefinitely.

**Confidence.** Verified (local test: holder `SIGKILL`ed, lock still `EWOULDBLOCK` until the inheriting child
exited).

**Change.** Gate: `ox-ticker` reports its open descriptors and the test asserts only 0, 1, 2; the lost test
uses a child that neither writes nor reads. Decide what happens to the child of a lost holder (it is still
running and unobserved).

### 14. Format version 1 is shaped by `ox-ticker`, not by a harness

**Sections:** Holder directory (`out-<offset>`, `exit`); Protocol; The holder format is a compatibility
contract.

**Failure.** Three things a harness needs are undefined, and `ox-ticker` cannot reveal them:

- stderr. One merged stream corrupts a line-delimited stdout protocol. Hypercube keeps stderr out of the output
  and stores its tail in the exit record.
- End of output. If the holder waits for EOF, a descendant that inherited stdout keeps the holder alive
  forever and `exit` never appears. Hypercube stops copying 1 s after the child exits.
- Bytes in JSON. Output is bytes; the protocol is JSON lines. Lossy conversion breaks multi-byte characters at
  chunk boundaries, invisible with ASCII ticker lines.

**Confidence.** Verified gaps; consequences likely.

**Change.** Specify all three. `ox-ticker` gains modes that write to stderr, leave a grandchild holding stdout,
and emit multi-byte and invalid UTF-8; gates compare bytes, not lines.

### 15. Subscribe cannot resume without a gap or a repeat, and nothing tests it before Task 4

**Sections:** Protocol ("read stored output … from an offset", "subscribe to new output"); Task 3 gate; Task 4
gate.

**Failure.** Read-then-subscribe as two requests leaves a window where bytes are missed or delivered twice.
Task 4's gate would catch it, but Task 3's gate checks only stored lines, so Task 4 starts on an unverified
subscribe and has to change the protocol and daemon.

**Confidence.** Verified from the text.

**Change.** One request: subscribe from an offset, delivering stored bytes then live ones, each message
carrying its offset. Task 3 gate: a protocol client subscribed from an arbitrary offset across `oxd` restarts
receives the exact byte stream.

### 16. The output wake-up is left open, but it decides the format and the Linux claim

**Sections:** Holder directory ("task 1 chooses the mechanism"); Linux ("only POSIX facilities"); Task 1 gate
("within 50 ms without fixed-interval polling").

**Failure.** With files as the only interface, not polling means `kqueue` on macOS and `inotify` on Linux:
neither POSIX, different per platform. A socket the holder writes to is portable but adds to the format. The
gate cannot tell the difference: a 10 ms polling loop passes "within 50 ms", and the timing assertion is flaky
under load. Hypercube polls at 25 ms.

**Confidence.** Verified from the text.

**Change.** Decide now. Either a holder socket that streams "output reached N" (which can also carry finding
7's controls), or accept polling for milestone 1 and drop the gate line. If it stays, the test asserts the
mechanism (a reader blocked with no wake-ups while the child is silent), not a latency.

### 17. The compatibility contract is permanent, untested, and silent on unknown versions

**Sections:** The holder format is a compatibility contract.

**Failure.** "Every version it has shipped" starts counting at the first `make install`, with a format built
for a test child (finding 14); each later change adds a version `oxd` must carry forever. No gate adopts an
old-format holder, so the contract can break unnoticed. Nothing says what `oxd` does with a version it does not
know, which is what an install of an older commit meets: misreading or deleting a live holder's directory.

**Confidence.** Verified from the text.

**Change.** State when the contract starts (the milestone that ships a harness), and until then allow a
breaking change when no holder is alive, with install refusing otherwise. State that `oxd` leaves a directory
of unknown version untouched and reports it. Task 3 gate: a fixture directory with an unknown version survives
`oxd` start.

### 18. The "deliberately broken `oxd`" collides with `--all-features`

**Sections:** Task 3 gate (last sentence); Makefile.

**Failure.** `make test` and `make lint` build with `--all-features`. If the broken daemon is a Cargo feature,
every test run uses the broken daemon. The roadmap also does not say whether the control is a permanent test or
a one-time demonstration; the second is a claim in a work log.

**Confidence.** Verified (Makefile).

**Change.** Specify the mechanism: a permanent test that runs the same assertions against a daemon started
with a test-only run-time switch and expects failure. Same for the Task 5 controls.

### 19. Install step details that will bite

**Sections:** Install steps 3–6.

- **Name-based signalling hits Go Ox.** The production stack runs processes named `ox` and `oxd`
  (`~/Applications/Ox.app/Contents/MacOS/`, labels `org.kestell.ox`, `org.kestell.oxd`). Any `pkill`/`pgrep`
  by name in the Makefile or tests kills or matches the author's working agents. Verified names. Change: state
  that install and tests address processes only by launchd label or by PID from the handshake.
- **Quit then open races.** `open` on a bundle whose old instance is still exiting activates the old instance
  and launches nothing. Likely. Change: wait for the old client PID to exit before `open`.
- **Old `oxd` starts new `ox-hold`.** Between the swap and the restart, the running `oxd`'s sibling path
  resolves to the new build (roadmap-experiments.md). A start request in that window pairs an old daemon with
  a new holder. Likely, narrow. Change: `oxd` resolves and opens `ox-hold` once at start, or the version rule
  in finding 17 covers it.
- **Two bundles with one identifier in `~/Applications`.** The staged copy, then the swapped-out bundle, sit
  beside the installed one as `.app` directories. LaunchServices may register both. Speculative. Change: stage
  under a name without the `.app` suffix.
- **No command does the swap.** `renamex_np` has no CLI. Unowned. Change: name the helper (a small binary in
  the workspace) in Task 5.
- **Agent plist changes are not applied by a restart.** launchd keeps the job definition from registration
  (header: plist changes need re-registration). Verified. Covered by the route chosen in finding 1.

### 20. Work no task owns

**Sections:** Tasks.

- **The signing certificate.** Which certificate, who creates it, and what `make install` does when it is
  absent. Hypercube falls back to ad hoc signing, which here changes the code identity on every build. First
  use of the key by `codesign` can raise a keychain dialog that stalls an unattended run (not verified).
- **The launch agent plist's contents.** `KeepAlive` form, `RunAtLoad`, log paths, `ProcessType`
  (`launchd.plist(5)`: unspecified means "light resource limits … throttling its CPU usage and I/O bandwidth";
  holders inherit the job's environment, and the agent `PATH` is `/usr/bin:/bin:/usr/sbin:/sbin`).
- **Uninstall.** Unregistering the agent, stopping holders, removing the bundle and state. `make test-upgrade`
  leaves real holders and rows in `~/.local/state/ox-rs` and `~/.local/share/ox-rs`.
- **Any Linux check.** "Not designed out" has no gate. Nothing compiles or runs the holder and daemon on Linux,
  and `linux/` appears in the layout with no task. Change: Tasks 1–3 run `make test` for `ox-hold`,
  `ox-protocol`, and `oxd` in a Linux container (Docker is installed here; Hypercube has
  `scripts/linux/Dockerfile`), or the layout drops `linux/` until its milestone.
- **Database and directory disagreement.** A holder directory with no row (crash between spawn and commit) and
  a row with no directory. State both outcomes; gate 3 covers neither.

### 21. `make test-upgrade` is a local, interactive test, and the roadmap does not say so

**Sections:** Task 5 gate; Milestone gate.

**Failure.** It needs a logged-in GUI session (SMAppService: "LaunchAgents cannot be registered from outside a
user context"), an unlocked login keychain, a prior successful install, and it quits and reopens a window on
the author's screen. It cannot run in CI or in an unattended agent session, so the task that builds it cannot
run its own gate without the author.

**Confidence.** Verified (header text; install steps).

**Change.** Say who runs it and when. Split out what can run headless: the full upgrade sequence against a
stack in temporary directories with `oxd` started directly (new binaries copied in, old `oxd` killed, new one
adopts), in `make test`. `make test-upgrade` then covers only bundle, signing, and launchd.

### 22. Guideline conflicts the tasks will trip over

**Sections:** The holder is a separate small binary.

- `M-MIMALLOC-APPS` (docs/rust/applications.md) says applications set mimalloc as the global allocator;
  `ox-hold` and `ox-ticker` are applications that must not. Verified. Change: record the exception.
- `M-UNSAFE` says avoid `unsafe`; "only the standard library and `libc`" makes every `flock`, `setsid`,
  `poll`, and signal call an `unsafe` block. `rustix` gives safe wrappers at the cost of one pure-Rust
  dependency. Change: state the choice and its reason.

### 23. Linux: `KillMode=process` works as stated and is documented as not recommended

**Sections:** Leaving the service's process tree; Linux.

**Failure.** `systemd.kill(5)`: "If set to process, only the main process itself is killed (not
recommended!)", because remaining processes "escape the service manager's lifecycle and resource management."
Holders stay in `oxd`'s control group, so the unit's memory accounting and OOM handling include every agent.
The usual alternative starts each holder in its own transient scope, which is a hook at holder spawn, not in
"service registration and installation" where the roadmap puts platform code.

**Confidence.** Documentation verified; not run on Linux.

**Change.** None for milestone 1 beyond wording: list holder spawn among the per-platform seams.

## Claims checked and found correct

- `renamex_np` with `RENAME_SWAP` swaps two `.app` directories in `~/Applications`; a process running from the
  swapped-out bundle keeps running after that bundle is deleted (roadmap-experiments.md).
- A `setsid` child survives `launchctl kickstart -k`, `launchctl kill SIGKILL`, and `launchctl bootout` of a
  plain launch agent; a child left in the job's group does not (roadmap-experiments.md). `launchd.plist(5)`
  `AbandonProcessGroup` documents the group kill.
- `kickstart -k` kills and restarts a loaded job (`launchctl(1)`); it delivered `SIGTERM`
  (roadmap-experiments.md); an unknown label exits 113.
- `SMAppService.agent(plistName:)` reads the plist from `Contents/Library/LaunchAgents`, and `BundleProgram`
  is a bundle-relative path supported only for SMAppService plists (SDK header; `launchd.plist(5)`).
- SMAppService requires a code-signed app (SDK header). `codesign` signs with an untrusted self-signed
  certificate, and the designated requirement is stable across builds (`Hypercube.app`: `Authority=Hypercube
  Local Signing`, `certificate leaf = H"77c8…"`).
- `flock`: held while the holder lives, `LOCK_EX|LOCK_NB` returns `EWOULDBLOCK`, released on `SIGKILL` (local
  test).
- Binding at a temporary path and renaming onto a stale socket file leaves the socket reachable at the new
  name; connecting to the stale file gives `ECONNREFUSED` (local test, macOS).
- `sun_path` is 104 bytes on macOS (`sys/un.h`; local test).
- `KillMode=process` kills only the main process (`systemd.kill(5)`).
- launchd's exit timeout is 5 s and minimum runtime 10 s for every user agent inspected on this Mac, including
  SMAppService-managed ones.
- GPUI Kit supports headless tests: `#[gpui_kit::test]`, `TestAppContext`, the `test-support` feature, and
  `cx.executor().allow_parking()` for tests that wait on real I/O (GPUI Kit docs). Task 4's reconnect test
  needs the last one.
- `objc2-service-management` 0.3.2 on crates.io provides the ServiceManagement bindings.

## Not verified

- cdhash pinning of the launch constraint for a team-less signature on macOS 27.2 (finding 1).
- The launch constraint's form for an Apple Development certificate.
- BTM behavior across a bundle swap: notification per install, duplicate or dropped entries.
- Holder survival through `SMAppService.unregister`.
- Whether quitting the client by Apple event raises an Automation consent prompt.
- Whether `codesign` prompts for key access with the local certificate.
- Privacy (TCC) attribution for a holder's child after the `oxd` that started it is gone and its bundle is
  replaced. `ox-ticker` touches nothing protected, so milestone 1 cannot show it.
- Anything on a Linux host: `sun_path` of 108, socket rename, `flock`, `KillMode=process` with left-over
  processes.
