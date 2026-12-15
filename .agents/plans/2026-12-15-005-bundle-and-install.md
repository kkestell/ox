# Bundle and install (Milestone 1, task 6)

## Goal

[Task 6, Bundle and install](../../docs/roadmap.md#6-bundle-and-install): retire the install spike.
Prove that a first install starts the signed client and daemon and that three more `make install`
runs, with no source edits, replace both while the same three holders and tickers keep running.
Prove the test detects the loss of those processes when `ur-hold` doesn't call `setsid`.

## Related code

- `Makefile:5–10,42–66`, `macos/Info.plist`, `macos/org.kkestell.ur.plist`: the bundle **already**
  builds the workspace in release mode, copies all four programs, signs the three helpers before
  the app and runs the built `ur install`. The agent has `BundleProgram`, `RunAtLoad` and
  `KeepAlive`. The recipes currently copy from `target/release` even if Cargo built elsewhere.
- `crates/ur/src/install.rs:30–95,110–150`, `service.rs:60–105`, `client.rs:38–55,266–300`:
  copy and rename/exchange, run the **installed** `ur register`, unregister with completion,
  register again, wait for a matching welcome, quit the old client by bundle ID, open the installed
  app, remove the previous copy. `open` succeeding doesn't mean the new client has connected.
  `client/transport.rs:44` identifies the real client as `ur`; the installer says `ur-register`.
- `crates/{ur,urd,ur-hold}/build.rs` track `UR_BUILD_ID`. `crates/ur-hold/src/layout.rs:107–111`
  embeds it in the holder via `write_metadata`. `src/bin/ur-ticker.rs` doesn't consume it. The
  variable being available to rustc doesn't put an unused string in a linked executable.
- `crates/urd/src/main.rs:35–75,109–116`, `stand_in.rs`: the last stub is an extra launch path **in
  addition to** real holder management. Every bundled daemon still starts two copies of itself.
  Each owns a lock and reopens `lines` without create for each append. The detached one can
  outlive both an uninstall and the deletion of the executable it mapped.
- `crates/ur-hold/src/serve.rs:111–144`, `start.rs:91–142`, `holder.rs:41–125`: the holder closes
  inherited descriptors, calls `setsid` before spawning the ticker, locks and publishes its
  directory. `Holder::open` gives the recorded PIDs and build; `status` checks the lock. A PID in
  a directory isn't evidence of a live process. `ur-ticker` writes `tick 1` immediately and
  serializes ticks and complete `echo …` lines under its stdout lock.
- `crates/urd/src/holders.rs:44–113,135–222,259–310`, `server.rs:114–212`, `store.rs:96–166`:
  adoption precedes the listener. A running database row can be visible before its drain makes
  progress. The watch sends an initial snapshot and status changes, **not** progress events.
  `Subscribe` reads committed SQLite chunks through `Store::read`, including after a restart.
  A reply has a request ID, not a holder ID; there's no subscription EOF message.
- `crates/ur/tests/install_spike.rs`: reuse the subprocess, launchd and mapped-image checks, not the
  spike's files, timestamps, control process or extra `SIGKILL` cycle. `crates/urd/tests/common/mod.rs`
  supplies `roots`, `HANG`, `until`, `pid`, `Client`, `watch` and `change`. The client tests already
  import it by path. `crates/urd/tests/holders.rs` exercises SQLite directly with private daemons;
  `crates/ur/src/client/tests/live.rs` drives a debug window, not LaunchServices or a signed build.
- `crates/ur-hold/tests/holder.rs::holder_leaves_its_starters_session_and_outlives_it` checks the
  session and process group under a shell. `launchd.plist(5)` documents group cleanup on job death
  unless `AbandonProcessGroup` is set. The spike's [live results](../work/2026-12-14-003-install-spike.md)
  show the same-group control dying during actual re-registration. Neither test covers real
  tickers across a bundle exchange.

Read-only inspection on this Mac: `launchctl print gui/<uid>/org.kkestell.ur` showed a running
`Contents/MacOS/urd`, and `lsof -a -p <pid> -d txt -Fn` resolved the executable to the installed
bundle. Its signature verified. Both spike writers were present, one in the job's group and one
reparented to launchd in its own group. The ordinary data root already has `ur.db` and WAL files.
The installed build string was in `ur`, `urd` and `ur-hold`, not in `ur-ticker`.

In a scratch copy under `/tmp` with a separate Cargo target directory, checked the ticker version
branch and the single-statement cfg below. Three release builds reported three supplied IDs.
The flagged holder and child inherited the starter's group; an unflagged rebuild put both in the
holder's new session and group. Both stopped through `ctl`. Also checked `plutil -insert … -json`
on copies of both plists. These were not launchd runs. No install, registration, live gate,
stand-in cleanup or observation of the installed window was performed while planning.

## Decisions

### Use the shipping install path, with fresh data

The real things under test are `~/Applications/Ur.app`, its code signatures, its launch agent in
`gui/<uid>`, the client opened by LaunchServices and **three actual replacements of that bundle**.
Don't run `urd` by hand or substitute a second label. The first install starts from no app and no
job; it supplies the daemon that starts the three holders. There can be no pre-install holders on
that first, empty stack. Do not uninstall, stop the client, kickstart the daemon or drop a holder
between the next three `make install` calls.

Use one fresh pair of roots from `common::roots()` for the entire four-install run. Keep the user's
real state and data where they are. An environment variable on the test process alone doesn't set
an SMAppService agent's environment. Give the test's copies of the two plists just those two path
settings **before signing**, and pass the same environment to `make install` for `ur register`.
`EnvironmentVariables` is the job's dictionary, `LSEnvironment` the app's. `open(1)` also documents
inheritance from the caller. The client's appearance in that private daemon's list proves it reached
the right socket. Don't change the login session's environment, add an app mode or teach `Paths`
about tests. The ordinary bundle uses the checked-in plists unchanged.

Prepare a signed ordinary bundle before disturbing an existing installation. Keep it separate from
the test copies. Install that ordinary bundle with its own `ur install` at teardown, including on
failure, so the registered app is never intentionally left pointing at a deleted test directory or
running the negative build. This is cleanup, **not** an install counted toward the gate. Don't
start the test over an active user workload. The negative test and the normal test are separate
opt-in runs; neither belongs in an unattended workspace suite.

### Compare the participants with the build, not just with each other

Have the same invocation of Make that supplied `UR_BUILD_ID` report it on successful install.
Compare `Welcome`, the one `ur` entry, the installed ticker's version and every **new** holder's
published build with that value. A consistent set of stale binaries must fail. Retain the initial
three `HolderInfo` values as the reference for the entire run. A survivor must still have its
**original** build; the daemon must not relabel it at adoption. A short-lived fourth holder after
**each** replacement checks that the new daemon can start the new helper. Stop that probe before
the next replacement. Ended probes stay in the database; match rows by ID, not count or position.

### Establish output order without clocks

After the new welcome, write a unique line to each survivor's `in`. Require its echo **and the
next numbered tick** in stored output. A tick buffered while the daemon was down can't follow an
echo of input the test hadn't sent yet. Read from zero through that tick on each build, checking
all chunk offsets, the previous exact prefix, every complete line and the ordered echoes. Use a
fresh watch snapshot to confirm the stored offset covers the observation. This proves continuity
and progress through the installed socket without adding a SQLite dependency to `ur`, racing two
unrelated SQL reads, trusting a last-line counter, or waiting a guessed number of tick intervals.

### One survival check for both builds

`ur_skip_setsid` removes only the holder's call to `setsid`. Put the fault in the **seed** release:
the three processes under test start before the first exchange. The replacing build is normal.
Record process groups at start for diagnosis, but don't reject a same-group holder before doing
the install. The meaningful failure is a successful exchange, new daemon and client, then the old
holder and child actually gone. A compiler error, approval prompt, bad signature, missing client,
wrong build, failed restore or timeout is not a successful negative check.

## Check your assumptions

None.

## Test plan

Replace `install_sequence_keeps_the_stand_in_running` with the ignored macOS integration test
`installed_upgrades_keep_three_holders`. It owns the four real installs; every positive gate item
is an assertion in that run. `upgrade_detects_holders_without_setsid` invokes the **same** scenario
with the bad seed and requires the specific disruption result. It needs a separate invocation
because the normal seed can't both detach and stay in the job's group. No existing headless or
native-window setup registers the agent. The old stack fails the bundled no-spike and ticker
build checks; the unmodified holder ignores the negative cfg and survives, failing the control.

| Task 6 gate item | Named test and observation | Remove this behavior to show the test fails |
| --- | --- | --- |
| First install, then three consecutive installs without editing source | `installed_upgrades_keep_three_holders`: empty start, four successful installs, four distinct release IDs, three exchanges with the same originals | Omit first placement; separately freeze the build ID for all four calls. |
| Same holder and child PIDs throughout | `installed_upgrades_keep_three_holders`: `assert_survivors` before and after every exchange, including OS liveness and the lock | Change only the PID in the post-adoption snapshot, then only the child PID. Also run the real process-loss control below. |
| New `urd` PID and expected build | `installed_upgrades_keep_three_holders`: `assert_installed_urd` matches the welcome to Make, launchd and the installed image | Skip re-registration on replacement; separately return a stale build in the observer's welcome. A failure at the installer's own matching-build check also rejects an old daemon. |
| Each stored sequence stays consecutive across installs | `installed_upgrades_keep_three_holders`: `checkpoint` and `check_history` on all three streams, including the final replay | Make the ticker skip a number, then repeat one; separately break a replay chunk's offset. |
| Each stream advances after the new handshake | `installed_upgrades_keep_three_holders`: each distinct post-welcome echo followed by another tick, covered by `stored` | Suppress adoption drains with output still stored from the first build; separately suppress ticks after the echo. Expect the named progress guard, not success on replay. |
| One connected `ur`, new PID and correct build | `installed_upgrades_keep_three_holders`: `installed_client` on every build | Suppress the client restart; separately send `dev` in the client's hello, then duplicate its connection. |
| A holder started after installation reports the new build | `installed_upgrades_keep_three_holders`: `start_ticker` for the three originals and each fresh probe, checking `Started`, watch and directory | Give only replacement `ur-hold` binaries a stale ID; separately lie in `Started` while the directory is correct. |
| `make test-upgrade` fails if holders skip `setsid` | `installed_upgrades_keep_three_holders` with the bad seed must exit nonzero; `upgrade_detects_holders_without_setsid` requires that exact first-exchange loss | Enable `ur_skip_setsid` in the seed. Restore the unconditional call even under that cfg and the negative test must fail because the holders survived. |

Run mutations one at a time in isolated source copies with their own Cargo target directories.
Use the unmutated, signed ordinary bundle for recovery, not one built from a source mutation.
Record which assertion or named hang caught each removal. Do not keep additional fault switches.

### `installed_upgrades_keep_three_holders`

1. Prepare the normal bundle and fresh roots. Uninstall any existing Ur via its own uninstaller.
   Require no installed bundle, no loaded job, no answering default daemon and no previous test
   state. Run `make install` once. Check launchd and the installed client, a private database and
   empty holder snapshot, no `spike` directory and no `.Ur.staged` left over.
2. Through this installed `urd` send three `StartHolder` requests for `ur-ticker --interval 100`.
   Require three different IDs and six distinct live PIDs, original builds and `Running`. Check
   that the new holder and ticker map the installed helpers. Collect one checkpoint per holder
   before any replacement. Print the IDs, both PIDs and last verified numbers.
3. Three times, check the original three and the current `ur` and `urd` immediately before the
   install, drop test sockets, run a fresh `make install`, then connect anew. Require the next
   build, new daemon and new client **before** checking survival. Check the same three identities,
   post-welcome markers and continued ticks. Start, check and stop a new probe. Recheck the single
   current client with the observer still connected. The test never helps Ur reconnect.
4. After the third exchange stop the three originals through `StopHolder`, observe terminal entries
   for the right IDs and check the stored output through each final `stored`. Verify their
   directories and all test PIDs are gone. Restore the ordinary installation, verify it answers
   on its ordinary socket and no test daemon answers on the private socket, then drop the roots.

### `upgrade_detects_holders_without_setsid`

1. Repeat the identical preparation, first install, seed starts and initial checkpoint. Build the
   first release with `RUSTFLAGS='--cfg ur_skip_setsid'`. Record the daemon, holder and ticker
   process groups before replacement. Do not use a test process to send any group signal.
2. Require a successful ordinary replacement including its own new build, launchd PID and single
   new client. Only then may `assert_survivors` return `Disruption`. Require replacement number 1,
   the recorded seed group matching the old daemon's for the disrupted pair, and `ESRCH` for both
   old PIDs. Verify the other two pairs disappear too. Run the same cleanup. If the scenario
   completes successfully, or fails in any other way, fail this test.
3. Also run the positive entry point with the fault enabled, not just the inverted check:
   `UR_SEED_RUSTFLAGS='--cfg ur_skip_setsid' make test-upgrade`. It must fail at the same survival
   assertion. Then run the unflagged gate and check all four installations. An expected failure must
   not leave the broken build registered.

## Implementation plan

### 1. Retire the daemon's extra launch path

Files: `crates/urd/src/main.rs`, `crates/urd/src/stand_in.rs`, `crates/urd/Cargo.toml`,
`crates/urd/tests/daemon.rs`, `Makefile`, `crates/ur/tests/install_spike.rs`.

- Delete `stand_in.rs`, its module declaration, the `stand-in` and `--stay` dispatch, the special
  error handling, the `Path` import, the usage suffix and `stand_in::start_all` in `serve`.
  Unnest the existing flag loop into `fn main() -> ExitCode`. Keep `--lock-wait`, positive
  `--segment-size`, `usage()` returning 2 for malformed or leftover arguments, and the final
  `daemon(lock_wait, segment_size)` call. The `BUILD_ID` constant still serves the log and welcome.
  Go directly from signal setup to `Store::open` and `Holders::open`; no change to adoption.
- Move `libc.workspace = true` from dependencies to dev-dependencies of `urd`. Only the signal
  assertions in `tests/holders.rs` still need it. The dependency set in the lockfile is unchanged.
- Move the no-`spike` assertion out of `handshake_reports_protocol_build_and_pid` into the new
  real-install run. An unbundled daemon already passed it while still shipping the stub. Check both
  old spellings with a nonexistent directory under a private root: exit 2, daemon-only usage, no
  directory created. Don't add a compatibility subcommand.
- Remove `test-spike` from `.PHONY` and the recipes. Retain the useful platform probes in step 3,
  then delete `install_spike.rs`, including `Line`, both stand-in readers, their lock cleanup,
  the time comparisons and the deliberate daemon kill. Do not ship code that recursively deletes
  a user's state on every install. Step 7 handles the existing two writers once.

### 2. Bind all four binaries to one release and isolate the negative build

Files: `Cargo.toml`, `crates/ur-hold/src/serve.rs`, `crates/ur-hold/src/bin/ur-ticker.rs`, `Makefile`.

- Add `'cfg(ur_skip_setsid)'` beside `'cfg(ur_skip_adoption)'` in the existing `unexpected_cfgs`
  check list. In `serve::start` put `#[cfg(not(ur_skip_setsid))]` on just
  `check(unsafe { libc::setsid() })?;` with its safety comment. Keep `close_inherited`, locking,
  publication, child setup and error propagation identical. No runtime option or Cargo feature.
- In the ticker's argument match add the sole-argument `--version` case. Print
  `println!("ur-ticker {}", env!("UR_BUILD_ID"));` and return before the first tick or echo thread.
  Include it in usage. Leave all existing interval, line and exit semantics alone. This gives the
  fourth binary an observable embedded ID without adding a line to a held stream. Check the
  unbundled binary reports `ur-ticker dev` and check the installed one after each build.
- In the Makefile default the build and plist paths, keeping the ordinary outputs the same:

```make
CARGO_TARGET_DIR ?= target
MACOS_DIR := macos
BUNDLE := $(CARGO_TARGET_DIR)/bundle/Ur.app
```

  Quote path expansions in the recipes. Build with `UR_BUILD_ID=$(BUILD_ID) cargo build --workspace
  --release --locked --target-dir "$(CARGO_TARGET_DIR)"` and copy all four executables from that
  same directory's `release/`. Use `"$(MACOS_DIR)/Info.plist"` and
  `"$(MACOS_DIR)/org.kkestell.ur.plist"`. Preserve the existing signing order, helper identifiers,
  real identity and verification. A command-line `BUNDLE=…/Ur.app` selects a separate assembly path
  for the gate; don't change `INSTALLED` or the label. Keep the existing single `BUILD_ID := …`
  expansion. End `install`, **after** `ur install` succeeds, with:

```make
	@printf 'Installed Ur build: %s\n' "$(BUILD_ID)"
```

  The test reads exactly this line, not Cargo's diagnostic output or a second Make invocation's
  ID. The task needs no changes to `install.rs`, `service.rs`, the checked-in plists, the three
  build scripts or the wire protocol.

### 3. Own the real install fixture and the ordinary recovery bundle

Files: `crates/ur/tests/upgrade.rs` (integration target), `crates/ur/tests/upgrade/install.rs`
(platform fixture), `Makefile`.

```rust
// upgrade.rs
#[path = "../../urd/tests/common/mod.rs"]
mod common;
#[path = "upgrade/install.rs"]
mod install;

// upgrade/install.rs — pub(super) where used by upgrade.rs
struct Installation { urd: Welcome, client: ClientInfo }
struct Fixture {
    root: TempDir,
    paths: Paths,
    ordinary: PathBuf, // signed ordinary Ur.app, not its installed destination
}
fn installed() -> PathBuf;
fn make() -> Command;
fn launchctl_print() -> Output;
fn launchd_job() -> String;
fn assert_absent(paths: &Paths);
fn assert_mapped(pid: u32, name: &str);
fn assert_installed_urd(welcome: &Welcome, expected: &str);
fn installed_client(paths: &Paths, urd: &Welcome, previous: Option<&Installation>) -> ClientInfo;
fn test_plists(dir: &Path, paths: &Paths);
impl Fixture {
    fn prepare() -> Self;
    fn paths(&self) -> &Paths;
    fn first_install(&self, seed_flags: Option<&OsStr>) -> Installation;
    fn upgrade(&self, previous: &Installation) -> Installation;
    fn install(&self, previous: Option<&Installation>, flags: Option<&OsStr>) -> Installation;
    fn restore(&self) -> anyhow::Result<()>;
}
```

1. `make()` starts in `Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")`. Base relative
   build paths there, not in the package's test working directory. Reuse the spike's `installed`,
   `launchctl_print` and `launchd_job`. Use `rustix::process::getuid` and the exact service target
   `gui/<uid>/org.kkestell.ur`. Keep command failures and their stderr visible. Use bounded
   `try_wait` polling for child commands that could hang, with a separate generous build guard
   (e.g. 20 minutes for a cold release build). Direct build stderr to the terminal and capture
   Make's stdout in a file under the fixture root, not an undrained pipe.
2. `prepare` runs **before** uninstall. Require the ordinary roots (reject nonempty inherited
   `UR_STATE_DIR`/`UR_DATA_DIR`), an ordinary, signed recovery bundle from the Make recipe below,
   and no published or pending user holders (`ur_hold::list` on the ordinary holders directory).
   If the app exists check its bundle identifier before invoking it. Fail safely on an unrelated
   app, a loaded job without its app, or an unexpected daemon on the ordinary socket. Use one
   nonblocking exclusive `File::try_lock` on a dedicated gate lock under `~/Applications` for the
   duration of both test variants, including restoration. Never take the daemon's lock.
3. Use `common::roots()` once. In a subdirectory of `root`, generate two plist copies from the
   checked-in files using `/usr/bin/plutil -insert <key> -json <object> -o <copy> <source>`.
   Build the object with `serde_json::json!({"UR_STATE_DIR": paths.state(), "UR_DATA_DIR": paths.data()})`.
   Use `LSEnvironment` for `Info.plist` and `EnvironmentVariables` for `org.kkestell.ur.plist`.
   Lint both. Keep the source plists and the recovery bundle untouched. `ur` already has `tempfile`,
   `serde_json`, `ur-hold`, `rustix`, `anyhow` and `ur-protocol`.
4. `first_install` runs `make uninstall` when present. Wait for `launchctl print` to report no
   job (113 here), the installed path to be absent and `UnixStream::connect` on the ordinary socket
   to yield `NotFound` or `ConnectionRefused`. Don't treat another launchctl error, a malformed
   welcome or timeout as absence. Check the new roots have neither a database nor a socket.
5. `install` runs `make install` with **command-line** `MACOS_DIR=<root>/macos` and
   `BUNDLE=<root>/bundle/Ur.app`, plus the two roots in the child environment. Only for an explicit
   faulty seed set `RUSTFLAGS` on this first Make child, removing any `CARGO_ENCODED_RUSTFLAGS`
   that would override it. Don't propagate seed flags to a replacement, the test executable or
   normal recovery. Do not pass `BUILD_ID`. Require success and exactly one nonempty, non-`dev`
   installed-build line. Print it and preserve `launchd_job()` on failure.
6. `assert_installed_urd` checks `PROTOCOL`, the expected build and the exact trimmed `pid = N`
   job line, then `assert_mapped(urd.pid, "urd")`. Generalize the spike's `lsof -a -p N -d txt -Fn`
   exact `n<installed>/Contents/MacOS/<name>` match for all four programs. Check the installed
   `ur-ticker --version` status and exact stdout, the absence of `.Ur.staged` and private `spike`,
   and the presence of `paths.database()`. Verify the signed installed app with `codesign --verify
   --deep --strict`. Never infer helper paths from `ps` or search processes by name.
7. For `installed_client` use a separate `common::Client::named(paths, "upgrade")` with that same
   welcome. Repeat `ListClients` on it with `until` while the app launches. Filter **only by name**
   `ur`, then require exactly one entry, the expected build, and a PID different from the old
   client's. Don't filter out the old PID or wrong builds before counting. Check the PID maps
   `ur` and the previous client has exited. Similarly require a different daemon PID and old
   daemon gone. Keep the last list in the failure diagnostic. Return the verified pair as
   `Installation`. Check all four IDs for uniqueness across the run, not only adjacent differences.

### 4. Check identities at the socket, directory and process boundaries

File: `crates/ur/tests/upgrade.rs`.

```rust
struct Survivor {
    original: HolderInfo,
    group: Pid,
    child_group: Pid,
    checked: Vec<u8>, // exact stored prefix through the last verified tick
}
#[derive(Debug)]
struct Disruption {
    replacement: usize,
    daemon_group: Pid,
    pairs: [(u32, u32, Pid, Pid); 3], // holder and child PIDs and their seed groups
}
fn start_ticker(paths: &Paths, build: &Installation) -> Survivor;
fn assert_running(paths: &Paths, row: &HolderInfo, original: &HolderInfo) -> Holder;
fn assert_survivors(paths: &Paths, build: &Installation, originals: &[Survivor; 3]);
fn stop_ticker(paths: &Paths, original: &HolderInfo) -> HolderInfo;
fn gone(raw: u32) -> bool;
```

- Open a fresh `watch(paths)` **before** `StartHolder`. Send start on a separate `Client`, check
  the response ID and `Started`, then `change` for that ID. Compare `id`, `pid`, `child`, `build`
  and `Running` on both, not the volatile `stored` fields. Check the request client's and watch's
  welcomes against `build.urd`. Reopen with `Holder::open(&paths.holders(), &id.parse()?)`, verify
  its `build()`, `pid()`, `child()` and `Status::Running`, and probe both processes with
  `test_kill_process(pid(raw))`. Require mappings of `ur-hold` and `ur-ticker` **at start only**:
  after the exchange the previous executable may be unlinked. Record both `getpgid` values.
- `assert_survivors` takes a **new** snapshot. Match exactly one running row per original ID and
  apply `assert_running` against the immutable original. A repeated start, dead child with a live
  holder, changed build or stale SQLite row cannot satisfy these checks. Ignore ended probes, not
  a second live copy. Recheck the old installation's daemon/client identities before each exchange.
- In the shared scenario, immediately after verifying a replacement's daemon and client, check
  the old PIDs **before** opening directories the new daemon may already have removed. If an
  original process is gone, return `Err(Disruption { … })` with the saved pairs, groups and
  replacement number; don't catch an arbitrary assertion panic as disruption. `gone` accepts only
  `Err(Errno::SRCH)` as death. On any other unexpected result fail the test. Otherwise call
  `assert_survivors`. The negative entry point verifies the recorded groups and waits for all six
  PIDs to disappear. Do not branch on the cfg in any of these observations.
- `stop_ticker` opens a watch before the request, sends `StopHolder` over a separate connection,
  checks `Stopping`, then waits for the matching terminal entry, `Exited` with signal 15 and
  `exit.end == stored`. Check process exit and directory removal. Return the terminal row for the
  final replay. On normal completion use this path for every probe and original.

### 5. Check all the stored bytes through a causally later tick

File: `crates/ur/tests/upgrade.rs`.

```rust
fn marker(id: &str, build: &str) -> String;
fn checkpoint(paths: &Paths, builds: &[Installation], holder: &mut Survivor);
fn read_output(paths: &Paths, urd: &Welcome, id: &str, through: Through<'_>) -> Vec<u8>;
enum Through<'a> { TickAfter(&'a str), End(u64) }
fn check_history(bytes: &[u8], id: &str, builds: &[Installation]) -> u64;
```

1. `checkpoint` uses the just-verified installation's welcome and fresh running row. Write
   `upgrade <id> <build>\n` once with `Holder::input` **after** that handshake. The expected
   complete output line is `echo upgrade <id> <build>\n`. Preserve the post-handshake snapshot's
   `stored` as a lower bound. Repeat for each original, including the seed checkpoint.
2. `read_output` uses a new `common::Client` per stream, asserts the identical welcome, sends
   `Subscribe { holder: id.into(), offset: 0 }` and accepts only `Output` on that request ID.
   Require `offset == bytes.len() as u64` and `1..=65536` decoded bytes per chunk. Append raw
   bytes. In `TickAfter`, stop at the first LF **after** the complete matching echo line and
   return through that LF. A single chunk may cross the boundary; never count half a line.
   In `End` stop at exactly the terminal offset, rejecting overrun. Use one real `HANG` deadline
   for the loop as well as the shared socket timeout: a stream of unrelated ticks must fail as
   `test hung: <id> … after <build>` too. Don't wait for connection close.
3. `check_history` starts at 1 every time. Each complete LF-terminated line must be exactly
   `tick <expected>\n` (increment once) or the **next** expected echo for this holder from `builds`.
   Require an initial tick, one echo per build in order, a tick after each echo, no other text,
   and no incomplete suffix. Return the last verified number. Check the full previous `checked`
   prefix byte-for-byte, not just that the latest number increased. Require the new end beyond the
   snapshot lower bound and a fresh snapshot's `stored >= end`. Save the prefix, log ID, build,
   byte end and tick. On final `End`, recheck the prefix and complete history through the exit.
4. A probe needs only its own first committed `tick 1\n`, build and identity checks. Subscribe
   from zero and verify the first seven bytes across arbitrary chunks before stopping it. Use the
   same reader with a byte-prefix bound, without requiring all prior build markers of a new ID.

### 6. Run one scenario and restore the normal stack

Files: `crates/ur/tests/upgrade.rs`, `crates/ur/tests/upgrade/install.rs`, `Makefile`.

```rust
fn scenario(fixture: &Fixture, seed_flags: Option<&OsStr>) -> Result<(), Disruption>;
fn run(seed_flags: Option<&OsStr>) -> Result<(), Disruption>;

#[test]
#[ignore = "replaces the installed Ur.app and login agent; run make test-upgrade"]
fn installed_upgrades_keep_three_holders() {
    let flags = std::env::var_os("UR_SEED_RUSTFLAGS");
    run(flags.as_deref()).expect("installed upgrade disrupted the original holders");
}

#[test]
#[ignore = "installs a deliberately broken seed; run make test-skip-setsid"]
fn upgrade_detects_holders_without_setsid() {
    let loss = run(Some(OsStr::new("--cfg ur_skip_setsid")))
        .expect_err("the faulty seed survived the real upgrades");
    assert_eq!(loss.replacement, 1);
    // Compare each saved group with loss.daemon_group and require both PIDs gone.
}
```

- `scenario` owns `Vec<Installation>` and `[Survivor; 3]`. Record the seed daemon's process group
  while it still exists. Populate the three with `std::array::from_fn`, collect all seed checks,
  then loop `for replacement in 1..=3` following the test plan. Change no source between calls.
  Use the existing `common` observer helpers; don't run Cargo from the daemon tests, start a
  parallel installer or share a socket carrying watch updates with synchronous replies.
- `run` owns `Fixture` **outside** the fallible scenario. Keep its lock, temporary roots and
  recovery bundle alive until restoration finishes. Install a `common::KillHolders` fallback
  **only for this fixture's private holders directory**. Normal success stops holders through the
  daemon and leaves that directory empty. On error or unwind run the fallback while the roots
  still exist. Preserve the original failure; never treat cleanup errors as evidence of disruption.
- Arrange finally-style cleanup, for example catch an unwind narrowly around `scenario`, restore,
  then `resume_unwind` the original panic. `restore` invokes the prebuilt ordinary app's
  `Contents/MacOS/ur install` without the test environment, replacing the temporary registration
  and client through the real install sequence. Verify the ordinary socket's welcome and client
  against the ordinary ticker's version, launchd and their installed images. Require the private
  socket to stop accepting. If restoration itself fails, report the command and job, retain the
  temporary directory with `TempDir::keep` if still referenced, and fail even on the negative
  path. Print the ordinary recovery command so an interrupted run can be repaired. Never remove
  the ordinary database, logs, socket, lock or holder tree.
- Add exact opt-in Make targets. `bundle` here prepares the ordinary signed app **once**; nested
  installs assemble elsewhere. Resolve the recovery path against the workspace root in Rust if it
  is relative. Keep `UR_SEED_RUSTFLAGS` scoped to the gated seed invocation. Use one target at a
  time; the real install is not a parallel test resource.

```make
.PHONY: test-upgrade test-skip-setsid
test-upgrade: bundle
	UR_RECOVERY_BUNDLE="$(BUNDLE)" cargo test -p ur --test upgrade --locked -- --ignored --exact installed_upgrades_keep_three_holders --nocapture

test-skip-setsid: bundle
	UR_RECOVERY_BUNDLE="$(BUNDLE)" cargo test -p ur --test upgrade --locked -- --ignored --exact upgrade_detects_holders_without_setsid --nocapture
```

  For source-removal checks, first preserve a separate signed ordinary bundle from unmodified
  source, then invoke the exact test binary with `UR_RECOVERY_BUNDLE` pointing there. Don't let a
  mutated `bundle` prerequisite overwrite that copy. Check a standalone ordinary `make bundle`
  with a nondefault `CARGO_TARGET_DIR` as well: all four executables and the signed bundle must
  come from that tree, not a stale workspace `target/release`.

### 7. Cut over the author's installation and observe the release window

- Before the first live gate, identify the old `standin` and `control` writers by their **current**
  last complete `lines` records, locks and exact `urd stand-in [--stay] <directory>` arguments.
  Check `~/.local/state/ur/spike` is the expected directory, not a symlink or an unrelated tree.
  With no user holders running, run an ordinary `make install` of the spike-free implementation.
  Re-registration should end the control. Keep open descriptors to both old locks, remove only
  the confirmed `~/.local/state/ur/spike` tree and wait for the locks to become available and the
  recorded PIDs to disappear. The surviving writer exits on its next failed reopen. A missing
  tree and already absent writers require no action. Stop on unexpected contents or identities.
  Verify no new `spike` after subsequent installs; don't signal by process name.
- Exercise the signed gates above on the desktop, serially. Record each release ID, daemon and
  client PID, original and probe IDs/builds, process pairs and tick checkpoints, the negative
  failure and recovery. Check both fresh temporary state and the restored ordinary job. Keep
  production data out of every automatic cleanup path.
- For the [milestone gate](../../docs/roadmap.md#milestone-gate), use a genuinely clean checkout.
  Observe the actual **installed release** window before and after a `make install` with three
  running tickers. Record both build labels and the three IDs and tails on each side; require
  the new labels, the same running rows and higher consecutive live numbers. Scroll to those IDs
  if older ended rows precede them. Stop only the three tickers started for this observation.
  The debug driver's screenshots and the socket client list can't prove the release painted those
  lines. Report the visual check and clean-checkout status separately; a dirty build or an
  unobserved window doesn't satisfy that part of the milestone.

## Documentation updates

- `docs/roadmap.md`: keep task 1's notification observations as history, mark its temporary
  target and stand-ins retired, and describe task 6's first install, three exchanges, isolated
  roots on the real login agent, ordinary recovery and `make test-skip-setsid`. Distinguish the
  expected nonzero faulty `make test-upgrade` from the passing negative check. Document the
  ticker's `--version` under **Build identifier**. Keep the gate and compatibility contract intact.
- `AGENTS.md`, **Checks**: name the two live targets, real desktop/login keychain and app/agent
  replacement, no active user holders, private test roots, normal restoration and the recovery
  command after interruption. Contrast them with `make test-client-window`, which never installs.
