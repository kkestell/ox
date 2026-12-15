# Milestone 1 pressure test

[Milestone 1](../../docs/roadmap.md#milestone-1-an-upgradable-stack) has three blockers in the install sequence and its acceptance test. The crates contain stubs and the Makefile has only lint, test and format targets. **Verified** identifies documented behavior, supplied measurements or a gap demonstrable from the plan. **Likely** identifies a concrete failure path that depends on an implementation choice. No Ox upgrade was run.

## Blockers

### 1. An enabled agent still needs updating

**Verified · Bundle, Signing, Install steps 3–5, Task 5 (161–180, 261–277).** Replacing `oxd` changes the agent executable. The installed macOS 27.2 SDK’s `ServiceManagement.framework/Headers/SMAppService.h` (lines 60–62, also [cited by Apple DTS](https://developer.apple.com/forums/thread/783539)) explicitly requires re-registration after executable or plist changes and recommends unregistering first for an executable change. The proposed client skips that work when the service is enabled. `launchctl(1)` documents `kickstart -k` as restarting a loaded job. It offers no documented replacement for re-registration. Apple warns the updated agent may fail to launch. A successful immediate restart alone cannot establish that the updated service will launch at login.

**Change.** Give Task 5 one update path run from the newly installed app. For an enabled, changed service, await successful asynchronous unregistration before registering the replacement. Synchronous unregistration does not wait for reaping, so its return alone cannot establish release of `oxd.lock`. The SDK (lines 189 and 215–218) identifies successful completion of `unregisterWithCompletionHandler:` as the point to re-register. Registration bootstraps the agent, so with keep-alive a further kickstart may be redundant. Require an expected-build handshake and holder progress through the actual registration cycle. Test a later launch after removing the swapped-out bundle.

### 2. First install fails before the code that registers the job can run

**Verified · Install steps 3–5, Task 5 and Milestone gate (175–181, 263–283).** With no installed bundle, swap returns `ENOENT`. Even with a bundle in place, an unloaded label makes kickstart fail with 113 before the new client opens. Both are measured in [the Mac experiments](roadmap-experiments.md#kickstart-of-an-unregistered-service) and [bundle swap](roadmap-experiments.md#bundle-swap). A test requiring an already connected daemon to start three holders never exercises bootstrap.

**Change.** Add a first-install case with no bundle or registration. Rename into an absent destination, use swap for replacement, and decide how to register from service status separately from path existence. Launch the installed app to register an absent agent. Report approval required, missing service configuration or registration error distinctly. Only claim success after the daemon answers. Seed the live-upgrade case from that working installation.

### 3. The required negative control targets the group holders have left

**Verified · Leaving the service’s process tree, Tasks 1 and 5 (131–133, 201, 275–276).** A successfully detached holder and its ticker are outside the daemon’s process group. Stopping that group should preserve them. The [plain launch-agent experiment](roadmap-experiments.md#launchd-job-stop-and-holder-survival) confirms exactly this distinction. Requiring failure rewards a test that detects the command or daemon exit reason even if the upgrade works. Conversely, Task 1’s parent-exit test can pass without detaching anything. Ordinary parent exit does not exercise launchd’s group cleanup.

**Change.** In Task 1 check the actual session and process groups of the ready holder and child against the launcher and require progress after launcher exit. In Task 5 start the test holders with detachment deliberately omitted under the actual agent, confirm they share its group, then perform the normal upgrade. Require failure on lost continuity for those holders. Confine deliberate breakage to the test’s own holders and clean up their children. Use the normal build for the positive run.

## High impact

### 4. The displayed ID and saved PIDs cannot prove replacement or adoption

**Verified gap · Build identifier, Install, Tasks 3–5 and Milestone gate (157–159, 175–181, 230–259, 268–283).** The only displayed build ID comes from the daemon. Leave the old client running and let it reconnect as Task 4 requires. It displays the new ID, and even its executable path can name the replacement, as the [swap experiment](roadmap-experiments.md#bundle-swap) shows. AppKit’s `NSRunningApplication.h` says a quit request can return before exit. Separately, a daemon that only reads saved PIDs and a consecutive prefix from SQLite can look current. Task 3’s offline exit exercises recovery of a finished holder but does not force progress by each survivor. No check starts a holder from the replacement.

**Change.** Record the old app instance, wait for its termination, then open the installed URL. Compare the new client’s own running build and the daemon handshake against a build ID established by the build, independently of the server’s reply. Observe that client receiving fresh output from that daemon. For each original ID verify live processes independently, then require consecutive output across the upgrade that advances again after the new handshake. In Task 3 send a unique echo via each survivor’s `in` during a confirmed daemon outage and require it exactly once in stored output after restart. Make skipped adoption fail on missing output. Start one more ticker and verify its holder and child come from the newly installed artifacts, for example by comparing running executable identities with the signed files. Run with distinguishable builds, including consecutive installs from unchanged sources. Keep the three originals through the repeated installs.

### 5. A signing identity does not establish background approval or restart policy

**Verified gap · Processes, Bundle, Signing, Task 5 (53–56, 161–169, 275–277).** [Apple TN3127](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements) distinguishes signing identity, code identifier and designated requirement. A login-keychain certificate alone does not establish how Background Task Management will treat successive builds. [Apple’s deployment guide](https://support.apple.com/en-gb/guide/deployment/depdca572563/web) documents approval prompts for work continuing after app quit on macOS 26 and later. The SDK distinguishes registered but denied from enabled. Even an enabled job can pass repeated explicit kickstarts with no automatic restart policy. `launchd.plist(5)` defaults `KeepAlive` to false, and `launchctl(1)` says kickstart overrides launch conditions. A daemon exit can then leave the user without service until the next explicit start.

**Change.** Make the selected signing identity and initial consent explicit prerequisites for unattended upgrades. Sign helpers before the enclosing app, verify nested signatures and compare each component’s designated requirement across two changed builds (`codesign(1)`). Exercise the signed agent with `KeepAlive=true` or equivalent. After client quit check continued output, then terminate only the daemon and verify automatic relaunch and adoption without installer or client help. Keep the three-install Settings check alongside service status and a real login check, with no expectation of holder survival across logout.

**Unverified on this Mac.** The effect of a swap on the registered URL, acceptance of the specific signing identity, preservation of approval, Settings attribution and holder survival through actual Service Management unregistration remain open. The supplied swap used ad hoc signatures and the job test used a plain plist. [Apple DTS](https://developer.apple.com/forums/thread/783539) confirms the SDK update contract and discusses a reported re-registration failure for a LaunchDaemon. That report does not establish the same failure for this LaunchAgent. Test the actual signed update early in Task 5 before relying on that sequence.

### 6. Discarding through the current end can hide the next bytes

**Likely · Holder directory, Draining output, Tasks 1 and 3 (102–129, 195–207, 226–241).** Suppose `out-0` contains bytes [0,4) and SQLite has committed through byte 4 exclusive. The whole file currently qualifies for discard. If removed while still open for append, bytes [4,8) can go into an unnamed file. A replacement daemon cannot reopen it. I reproduced that file behavior on this Mac with a throwaway segment. The open file grew to eight bytes with no directory entry, consistent with `unlink(2)`. The plan leaves the discard signal unspecified. Sending it over `in` as defined would feed it to the ticker.

**Change.** Task 1 should define offsets as the next byte to read and specify how a segment becomes closed to further writes. Allow removal only of closed segments ending at or before the committed offset. One simple option is for the library to unlink older segments once a successor proves closure. Keep the active one until rotation or final cleanup. Task 3 should commit bytes and cursor in [one SQLite transaction](https://www.sqlite.org/transactional.html) and repeat eligible cleanup from that cursor on adoption. Inspect the committed prefix independently of the daemon’s read API, including a restart after commit but before discard. Test a live writer caught up exactly to EOF, further writes and restart. Force actual rotation and show a specific committed segment existed and disappeared while unread bytes remained accessible.

### 7. Seeing an exit after reading EOF does not prove the final bytes were stored

**Likely · Holder directory, Draining output, Task 3 (113–129, 226–241).** A reader catches up, the ticker finishes, and the holder appends its final line and publishes `exit`. The reader can now see `exit` after its earlier EOF, store the status and remove the directory with the final line unread. This respects the writer’s specified ordering. A consecutive prefix still passes the line-number check. The ticker description gives no expected final line or way to finish normally. When the child exits while the daemon is down the holder has already exited, so a drain that requires a live discard recipient can never finish.

**Change.** Treat the published exit as proof of a stable end. Re-drain after observing it or check a final byte offset in the record. Commit the full prefix before or with terminal status, then remove the directory without a live acknowledgement. On restart finish cleanup if status was committed first. Give Task 1’s ticker a deterministic finish, for example a final numbered line and known status triggered via its existing input. Task 3 should prove the exact last byte and status both during a live drain and with the daemon confirmed absent, then read them again after directory removal and restart.

### 8. An event can be missed across adoption or rotation

**Verified gap · Holder directory, Linux, Task 1 (117–118, 183–186, 207).** In a throwaway macOS `kqueue` probe watching both directory and current file, appending to the existing segment produced only a file event. Creating the successor produced a directory event. A directory-only vnode watch can leave a tail stalled until rotation. Watching just the old file misses its successor. Reading before arming a watch can also strand the last write when nothing else follows. A fast timer would pass the 50 ms timing check.

**Change.** Task 1 should demonstrate an already open segment, a rollover and a final isolated write across attachment with no later write to wake the reader. Arm and recheck from the cursor, treating notifications as hints (`kqueue(2)` aggregates them). Inspect the waiting path for fixed polling separately from measuring latency. Keep notification mechanics local to the holder library. Darwin vnode events and [Linux inotify](https://man7.org/linux/man-pages/man7/inotify.7.html) differ, and [flock(2)](https://man7.org/linux/man-pages/man2/flock.2.html) is BSD. Describe the shared contract without requiring identical POSIX implementations.

### 9. Separate read and subscribe calls lack a handoff rule

**Verified gap · Protocol, Tasks 2–4 (144–155, 211–212, 226–228, 248–259).** With a future-only subscription, read through offset N, commit a line, then subscribe. That line belongs to neither response. Reversing those calls can deliver it twice. The gap recurs on reconnect. Byte offsets also permit disconnect partway through a line. The protocol leaves status refresh unspecified when a quiet holder exits or another client starts one. Task 3 can pass without serving a subscription and Task 4 can pass headless tests against events the daemon never sends.

**Change.** Define the cursor and status refresh contract with the protocol, then gate Task 3 with a real socket subscriber. For example, subscribe from an inclusive byte offset and deliver contiguous committed ranges through catch-up and live output. Specify how the list refreshes on lifecycle changes. If Task 4 drops a partial line on disconnect, resume at the first byte after the last displayed complete line. Test a commit during attachment, a mid-line disconnect, a silent exit and both UI controls against observable daemon state.

### 10. Socket publication and process exit are insufficient readiness checks

**Verified gap · One daemon, Stopping `oxd`, Tasks 2–4 (135–146, 214–222, 255–259).** In a throwaway local stream-socket test, connecting to the stale name returned `ECONNREFUSED` (61). Binding and listening at a temporary path and renaming over it allowed a fresh exchange. The lock excludes competing owners but cannot make the old listener serve until replacement. A client that reconnects once on EOF can stay offline. The stale-socket case requires a connection only after restart. Its signal test can also pass with no handlers, the default for both signals being termination (`sigaction(2)`).

**Change.** Preserve the single lock owner through socket teardown. Check that a restart with live holders can acquire the lock, since any inherited duplicate lock descriptor would share its lifetime (`flock(2)`, `execve(2)`). In Task 2 show the losing daemon leaves the winner serving, check the reply PID against the launched process and require handled, successful exits. In Task 3 exercise shutdown with pending writes and inspect SQLite before any replacement can replay them. In Task 4 hold the replacement back until a connection attempt fails, then require a fresh handshake and resumed traffic. In Task 5 bound the wait for the expected new build, reporting registration or startup failure instead of treating process launch as success.

### 11. A holder directory has no defined point at which it is safe to adopt

**Likely · Holder directory, Tasks 1 and 3 (102–115, 195–205, 226–232).** A directory with just `version` can be a start in progress. The lock can also be held before `child` or `in` exists. If start returns at spawn, an immediate open, stop or upgrade can see a partial holder. At the other end, a reader that first sees no `exit` and then obtains the lock after a normal finish can misclassify a clean exit as lost. No gate pins down either observation order.

**Change.** Task 1 should define when a holder is discoverable and when start succeeds. Ensure detachment, ownership and the required endpoints are ready before reporting success. For example, publish the fully initialized directory as one unit, or mark readiness explicitly and have Task 3 revisit starts in progress. For a published holder, recheck `exit` after acquiring the released lock before declaring loss. Test immediate use from an independent opener and clean termination across a liveness check, alongside the existing kill case.

### 12. The stop request has no required observable result

**Verified gap · Processes, Stopping `oxd`, Tasks 1, 3 and 4 (55, 135–137, 195–207, 230–241, 248–259).** A no-op stop can return success while all three tickers keep printing until the separate offline exit. The remaining running PIDs still match and the only required terminal record is for the child that finished offline. Killing the holder directly also defeats its role as the child’s exit recorder. After restart the new daemon cannot collect an unrelated child’s status with `waitpid` (Darwin `wait(2)` and the [observed reparenting](roadmap-experiments.md#launchd-job-stop-and-holder-survival)).

**Change.** Specify how an independent opener requests child termination while the holder drains and records the outcome. Task 1 should test that operation. Task 3 should stop an adopted ticker through the daemon while it is up, verify the child and holder actually end, require its terminal record and final output, and show another ticker advances. Distinguish this ID from the independently finished one.

## Remaining task dependencies

### 13. Same-source tests cannot enforce the holder compatibility promise

**Verified gap · Holder format, Tasks 1, 3 and 5 (120–123, 195–207, 230–244, 263–277).** Changing how offsets or exit records are encoded in both writer and reader without changing `version` passes a same-checkout rebuild. An already running older writer still emits the old layout. No task defines the shipped v1 baseline, so a new reader can fail on those directories despite passing every restart test.

**Change.** Task 1 should pin v1’s reader-visible semantics, including offset units, exit encoding and control operations. Task 3 should read a fixed prior representation independent of the current writer. At the first format change keep a live old-writer test through adoption, output, stop and cleanup. Define when a format counts as shipped. Avoid building a multi-version framework before a second format exists.

### 14. Repeated installs need a build ID independent of Cargo freshness

**Verified gap · Build identifier, Tasks 2 and 5 (157–159, 216–217, 271–277).** [Cargo’s change detection](https://doc.rust-lang.org/cargo/reference/build-scripts.html#change-detection) can reuse an unchanged package and its build-script output. A timestamp computed only there can stay unchanged through repeated installs or a client-only edit. Conversely, a runtime timestamp changes when relaunching yesterday’s executable. Task 2 only checks receipt of an ID. This workspace also has no commit yet (`git rev-parse --verify HEAD` failed), so the commit component currently has no value.

**Change.** Assign generation to the build invocation in Task 2 and establish a committed baseline before the clean-checkout run. Pass one commit, dirty flag and distinct build time as a tracked compile-time input for the components Task 5 checks. Verify the ID stays fixed on restart of the same executable and changes on the next install. Use that expected value for finding 4.

## Claims checked and found correct

- The app-relative `BundleProgram` and `Contents/Library/LaunchAgents` location are supported for a registered agent. See Darwin `launchd.plist(5)` and [Apple’s Service Management documentation](https://developer.apple.com/documentation/servicemanagement/smappservice).
- [The supplied APFS swap](roadmap-experiments.md#bundle-swap) preserved the running executable through deletion of the old bundle. Darwin `rename(2)` confirms atomic exchange on supporting filesystems.
- [The supplied agent experiment](roadmap-experiments.md#launchd-job-stop-and-holder-survival) supports process-group escape with `setsid`, consistent with Darwin `setsid(2)` and `launchd.plist(5)` under `AbandonProcessGroup`.
- Renaming a listening Unix socket over a stale one worked in the local probe. Darwin `flock(2)` supports exclusive nonblocking contention checks on the same file.
- [systemd.kill(5)](https://www.freedesktop.org/software/systemd/man/latest/systemd.kill.html) confirms `KillMode=process` targets the main process on stop. It discourages this mode because survivors remain outside normal service lifecycle management. No Linux unit was run.
