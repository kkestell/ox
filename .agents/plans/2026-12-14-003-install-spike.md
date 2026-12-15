# Install spike (Milestone 1, task 1)

## Goal

`docs/roadmap.md` task 1: prove the install sequence with stub programs before any holder code
exists. When the work is done:

- `make install` builds the workspace in release mode with a new build identifier, assembles and
  signs `Ur.app`, and runs that bundle's `ur install`, which places the bundle at
  `~/Applications/Ur.app`, registers `urd` again through `SMAppService`, waits for the new `urd`'s
  handshake, restarts the client, and removes the previous bundle.
- `make uninstall` quits the client, unregisters `urd`, and removes the bundle.
- The stub `urd` takes the daemon lock, answers a handshake with its build identifier and PID, and
  starts a stand-in holder and a control stand-in.
- `make test-spike` runs the automatable gate items against the real `~/Applications/Ur.app`.
- The author has run the gate, and the roadmap records the notifications and prompts each install
  produces.

The install mode, the registration module, the bundle files, the signing setup, the build
identifier, and the Makefile targets are the lasting code. The `urd`, `ur-hold`, client, and
handshake in this task are stubs that tasks 2, 3, and 5 replace.

## Related code

- `docs/roadmap.md:59` — Name: bundle `Ur.app`, bundle identifier and launch agent label
  `org.kkestell.ur`, state directory `~/.local/state/ur`. Scripts and tests find processes by PID,
  socket, or launch agent label.
- `docs/roadmap.md:89` — Paths: `urd.sock`, `urd.lock`, `urd.log` in the state directory.
- `docs/roadmap.md:105` — `ur-hold` depends only on the standard library and `libc`.
- `docs/roadmap.md:165` — `ur-hold` calls `setsid` so launchd does not end it with `urd`'s process
  group.
- `docs/roadmap.md:174` — One daemon: exclusive `flock` on `urd.lock`, a second `urd` waits up to
  ten seconds, the socket is bound at a temporary path and renamed onto `urd.sock`.
- `docs/roadmap.md:197` — Build identifier: commit, uncommitted-changes flag, and time, passed in
  an environment variable each binary's build script tracks; `dev` outside `make`.
- `docs/roadmap.md:204` — Bundle layout and the launch agent plist keys (`BundleProgram`,
  `RunAtLoad`, `KeepAlive`).
- `docs/roadmap.md:209` — Registration: register on launch when not enabled; register again on
  every install (unregister, wait for the completion handler, register with retries for five
  seconds).
- `docs/roadmap.md:216` — Signing: helpers first, then the bundle, with the Apple Development
  identity.
- `docs/roadmap.md:222` — Install steps 1–4 and `make uninstall`; `docs/roadmap.md:238` — the
  fallback if `SMAppService` cannot pass this task's gate.
- `docs/roadmap.md:258` — Task 1 and its gate.
- `Makefile:1` — has `lint`, `test`, `format` only. `make` here is GNU Make 3.81.
- `Cargo.toml:11` — `[workspace.dependencies]` holds only `mimalloc`; every dependency is declared
  there with `default-features = false` (`docs/rust/project.md`, M-CARGO-WORKSPACE).
- `crates/ur/src/main.rs:1`, `crates/urd/src/main.rs:1` — empty `main` with the mimalloc global
  allocator. `crates/ur-hold/src/main.rs:1` — empty `main`. `crates/ur-hold/src/lib.rs:1` and
  `crates/ur-protocol/src/lib.rs:1` — a crate doc comment only.
- `.gitignore:1` — `/target`, which covers the bundle the build assembles in `target/bundle`.
- `SMAppService.h` in the macOS SDK (`ServiceManagement.framework/Headers`): the agent plist is
  read from the calling app's `Contents/Library/LaunchAgents`; `unregisterWithCompletionHandler:`
  calls its handler on a libdispatch queue after the running process has been killed, after which
  re-registering is safe; statuses are not registered, enabled, requires approval, not found.
- `objc2-service-management` 0.3.2, `src/generated/SMAppService.rs`: `agentServiceWithPlistName`,
  `registerAndReturnError`, `unregisterWithCompletionHandler(&block2::DynBlock<dyn Fn(*mut NSError)>)`,
  `status`, and `openSystemSettingsLoginItems` are all `unsafe fn`; they need the crate features
  `objc2`, `objc2-foundation`, `block2`, and `SMAppService`.
- `objc2-app-kit` 0.3.2: `NSRunningApplication::runningApplicationsWithBundleIdentifier` and
  `processIdentifier` (feature `libc`) are safe; `NSApplication::sharedApplication(mtm).run()`
  needs features `NSApplication` and `NSResponder`. Iterating the returned `NSArray` needs
  `objc2-foundation`'s `NSEnumerator` feature.
- `rustix` 1.1: `fs::renameat_with(CWD, a, CWD, b, RenameFlags::EXCHANGE)` is `renamex_np` with
  `RENAME_SWAP` on Apple targets; `process::kill_process`, `test_kill_process`, `getpid`, `getuid`.
- `std::fs::File::try_lock` (stable since Rust 1.89; the workspace's `rust-version` is 1.97) is
  `flock(LOCK_EX | LOCK_NB)` on Unix.
- On this Mac: one valid code-signing identity whose name starts `Apple Development`; no
  `org.kkestell.ur` job is loaded (`launchctl print gui/<uid>/org.kkestell.ur` exits 113);
  `launchctl print` for `SMAppService` jobs shows `pid = <n>` while running and no absolute program
  path; the repository has no commit yet, so `git rev-parse HEAD` fails.

A scratch copy of the workspace with the code proposed below passed `make lint` and `make test`,
built a new identifier into `ur` and `urd` on each `make bundle`, and signed and verified the bundle
ad hoc. Running the stub `urd` under a throwaway `HOME` showed the lock handoff to a second `urd`,
the stand-in in its own process group, and the control stand-in in `urd`'s. Nothing was signed with
the real identity and nothing was registered.

## Design

### Ownership

- **Build identifier.** The `Makefile` computes it once per invocation and passes it as
  `UR_BUILD_ID` to the release build in the `bundle` target. Each binary crate's `build.rs` turns
  it into a compile-time `UR_BUILD_ID` (`dev` when unset), and each binary reads it as its own
  `BUILD_ID` constant.
- **Registration.** launchd holds the registration. `crates/ur/src/service.rs` is the only code
  that calls `SMAppService`; it acts on the launch agent of the bundle the calling executable is
  in. The rest of `ur` sees `service::Status` and four functions.
- **The installed bundle.** `crates/ur/src/install.rs` owns the installed path
  (`~/Applications/Ur.app`), the staging path (`~/Applications/.Ur.staged`), and the order of the
  install steps. The `ur` in the built bundle places the bundle; the `ur` in the installed bundle
  registers `urd` and checks the handshake, because the registration it must act on is the
  installed bundle's.
- **Running clients.** `crates/ur/src/client.rs` finds them by bundle identifier and ends them.
- **The daemon lock and socket.** `urd`.
- **Whether a stand-in is running.** The stand-in, through the lock in its directory. `urd` starts
  both stand-ins on every start; one whose directory is already locked exits at once.
- **The handshake's wire form and the state directory path.** `ur-protocol`.

### Boundaries

- `make` → `cargo`: the environment variable `UR_BUILD_ID`.
- `make` → `ur`: the first argument selects the mode. `Mode::from_args` checks it once.
- `ur install` → installed `ur register`: a child process. Its exit status is the result; its
  standard error passes through to the terminal.
- `ur` ↔ launchd: `SMAppService`, inside `service`. `SMAppServiceStatus` is mapped to
  `service::Status` in `service::status`, and `NSError` to a string in `service::describe`.
- `ur`, the gate test ↔ `urd`: `urd` answers each connection on `urd.sock` with one line,
  `<build identifier> <pid>\n`, and closes it. `ur_protocol::handshake` parses the line into
  `Handshake`. A build identifier contains no space.
- `urd` → `ur-hold`: arguments `[--stay] <directory>`. The stand-in owns `lock` and `lines` in the
  directory. Each line is `<number> <pid> <unix milliseconds>\n`, written with one `write`. The
  gate test parses lines into `Line`.

### State

```rust
// crates/ur/src/main.rs
/// What one run of `ur` does, chosen by its first argument.
enum Mode {
    /// Runs the desktop client.
    Client,
    /// Installs the bundle this executable is in as `~/Applications/Ur.app`.
    Install,
    /// Registers `urd` again and waits for this build's `urd` to answer.
    Register,
    /// Unregisters `urd` and removes the bundle this executable is in.
    Uninstall,
}

// crates/ur/src/service.rs
/// Whether launchd will run `urd`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status { NotRegistered, Enabled, RequiresApproval, NotFound }

// crates/ur/src/install.rs
/// A bundle that an install replaced, left at the staging path until it is removed.
#[derive(Debug)]
struct ReplacedBundle(PathBuf);
```

`place_bundle` returns `Option<ReplacedBundle>`: `None` after a first install, where a rename left
nothing at the staging path, and `Some` after an exchange. Step 4 removes only what step 1 returned.

Registration moves between statuses as follows. `register` takes not registered or not found to
enabled, or to requires approval when the user has disallowed the item. `unregister` takes enabled
or requires approval to not registered and ends `urd`. `register_again` is `unregister` then
`register`.

### Performance

Nothing here is on a hot path. The stand-in opens, appends to, and closes its file once per 100 ms.
`place_bundle` copies with `std::fs::copy`, which clones files on APFS, so an install's copy does
not grow with the size of the executables. The gate test rereads a stand-in's whole `lines` file on
each poll; the file grows about 250 bytes a second.

### Failures

- **No signing identity, or more than one matches.** `codesign` fails in `make bundle`; nothing
  installed changes.
- **Copying the bundle fails.** `ur install` fails with the installed bundle untouched. The next
  install removes what was left at the staging path.
- **Registration fails, or the new `urd` does not answer within ten seconds.** `ur register` exits
  non-zero after printing the `SMAppService` error, or the build it waited for, the registration
  status, and the last handshake result. `ur install` then fails. The new bundle stays installed,
  the client is not restarted, and the previous bundle stays at the staging path until the next
  install.
- **`urd` requires approval.** Registration fails with launchd's denial and the status reads
  requires approval. The client, when launched, opens Login Items in System Settings.
- **The unregistration's completion handler is not called within 30 seconds.** `unregister` fails
  with `no answer from launchd`.
- **A running client does not exit within ten seconds of `SIGTERM`.** `ur install` or
  `ur uninstall` fails with its PID.
- **The client cannot register `urd` at launch.** It prints the error and exits. Task 5's client
  shows it in the window.
- **A second `urd` cannot take the lock within ten seconds.** It writes the error to `urd.log` and
  exits with status 1.
- **A gate item fails because of what `SMAppService`, launchd, or code signing does**, not because
  of a defect in this task's code. The work stops and reports the item, the test output, and
  `launchctl print` for the job to the author. The roadmap's fallback is a separate plan.

## Decisions

- **Only `make bundle`'s build receives a build identifier.** `make lint` and `make test` build
  with `dev`. Passing a new identifier to every `make` invocation would recompile `ur` and `urd`
  on each lint and test run.
- **`ur` and `urd` use `anyhow`** as their application error type (M-APP-ERROR). `ur-protocol`
  returns `std::io::Error`, and `ur-hold` uses only the standard library and `libc`.
- **`ur` uses `rustix`** for the bundle exchange and for signals, which keeps `unsafe` in `ur` to
  the `SMAppService` calls. `ur-hold` calls `libc::setsid` directly, as the roadmap requires of it.
- **The control stand-in is a second process the stub `urd` always starts**, with `ur-hold --stay`,
  in place of a `--cfg` build. The stubs never ship, and running both stand-ins through every
  install shows the stand-in surviving and the control dying in the same run, without a second
  build.
- **The stand-in opens `lines` for each line.** Removing `~/.local/state/ur/spike` then ends both
  stand-ins, which is how the gate run cleans up after `make uninstall`.
- **The stub handshake is one text line.** Task 3 replaces it with the roadmap's JSON protocol.
- **The bundle holds `ur`, `urd`, and `ur-hold`.** `ur-ticker` joins it when task 2 creates it.
  The bundle has no icon; none exists yet.
- **`codesign` selects the identity by the name fragment `Apple Development`**, which survives the
  certificate's yearly renewal. `SIGN_IDENTITY` overrides it.
- **Helpers are signed with explicit identifiers** `org.kkestell.ur.urd` and
  `org.kkestell.ur.ur-hold`, so the launch constraint's signing identifier does not depend on a
  file name.
- **`Info.plist` is a static file** with `CFBundleVersion` `1`. The build identifier is not in it.

## Implementation plan

Each task ends with `make lint` and `make test` passing. `make` passes `--locked`, so after each
change to a `Cargo.toml`, run a `cargo build --workspace` without `--locked` once to update
`Cargo.lock`.

### 1. Stub handshake in `ur-protocol`

Files: `Cargo.toml`, `crates/ur-protocol/src/lib.rs`

- `Cargo.toml`: add `ur-protocol = { path = "crates/ur-protocol", version = "0.1.0" }` to
  `[workspace.dependencies]`.
- `crates/ur-protocol/src/lib.rs`: add the handshake and the paths both sides need. `handshake`
  fails with `ErrorKind::InvalidData` on a malformed line.

```rust
/// What `urd` reports about itself to a client that connects.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Handshake {
    /// Build identifier of the answering `urd`.
    pub build: String,
    /// Process ID of the answering `urd`.
    pub pid: u32,
}

/// Returns the state directory, `~/.local/state/ur`.
pub fn state_dir() -> io::Result<PathBuf>;

/// Returns the path of the client socket, `urd.sock` in the state directory.
pub fn socket_path() -> io::Result<PathBuf>;

/// Writes `urd`'s side of the handshake to a connected client.
pub fn answer(mut client: &UnixStream, build: &str) -> io::Result<()> {
    writeln!(client, "{build} {}", std::process::id())
}

/// Connects to `urd` and reads its handshake.
pub fn handshake() -> io::Result<Handshake>;
```

`state_dir` uses `std::env::home_dir()`. Each public function documents its errors under
`# Errors`.

### 2. Stand-in `ur-hold`

Files: `Cargo.toml`, `crates/ur-hold/Cargo.toml`, `crates/ur-hold/src/main.rs`

- `Cargo.toml`: add `libc = { version = "0.2.191", default-features = false }`.
- `crates/ur-hold/Cargo.toml`: `libc.workspace = true`.
- `crates/ur-hold/src/main.rs`: `main` parses `[--stay] <directory>` and exits with status 2 on
  anything else, 0 when `stand_in` returns `Ok`, 1 on an error. The order in `stand_in` is the
  point: leave the session first, then decide whether another stand-in owns the directory, then
  write.

```rust
/// Time between the stand-in's lines.
const TICK: Duration = Duration::from_millis(100);

/// Appends a numbered line to `lines` in `dir` every [`TICK`] while holding `lock` there.
///
/// Returns at once when another stand-in holds the lock.
fn stand_in(detach: bool, dir: &Path) -> io::Result<()> {
    if detach {
        // SAFETY: `setsid` takes no arguments and only changes this process's session.
        if unsafe { libc::setsid() } == -1 {
            return Err(io::Error::last_os_error());
        }
    }
    let lock = File::create(dir.join("lock"))?;
    match lock.try_lock() {
        Ok(()) => {}
        Err(TryLockError::WouldBlock) => return Ok(()),
        Err(TryLockError::Error(error)) => return Err(error),
    }
    let lines = dir.join("lines");
    OpenOptions::new().create(true).append(true).open(&lines)?;
    let pid = std::process::id();
    for number in 1_u64.. {
        let millis = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_millis());
        // Opening the file for each line ends the stand-in once its directory is removed.
        OpenOptions::new()
            .append(true)
            .open(&lines)?
            .write_all(format!("{number} {pid} {millis}\n").as_bytes())?;
        thread::sleep(TICK);
    }
    Ok(())
}
```

### 3. Stub `urd`

Files: `Cargo.toml`, `crates/urd/Cargo.toml`, `crates/urd/build.rs`, `crates/urd/src/main.rs`

- `Cargo.toml`: add `anyhow = { version = "1.0", default-features = false }`.
- `crates/urd/Cargo.toml`: `anyhow = { workspace = true, features = ["std"] }`,
  `ur-protocol.workspace = true`.
- `crates/urd/build.rs`: embeds the build identifier.

```rust
//! Embeds the build identifier that `make install` passes in `UR_BUILD_ID`.

fn main() {
    println!("cargo::rerun-if-env-changed=UR_BUILD_ID");
    let id = std::env::var("UR_BUILD_ID").unwrap_or_else(|_| "dev".to_owned());
    println!("cargo::rustc-env=UR_BUILD_ID={id}");
}
```

- `crates/urd/src/main.rs`: keep the allocator. `main` resolves the state directory, runs `serve`,
  and on an error appends it to `urd.log` with `log` and exits with status 1. `SIGTERM` keeps its
  default action.

```rust
/// Build identifier embedded by the build script.
const BUILD_ID: &str = env!("UR_BUILD_ID");

/// How long a starting `urd` waits for a running one to release the daemon lock.
const LOCK_WAIT: Duration = Duration::from_secs(10);

fn serve(state: &Path) -> Result<()> {
    fs::create_dir_all(state).context("creating the state directory")?;
    let _lock = take_lock(&state.join("urd.lock"))?;
    start_stand_in(&state.join("spike/standin"), true)?;
    start_stand_in(&state.join("spike/control"), false)?;

    let pending = state.join(format!("urd.sock.{}", std::process::id()));
    let listener = UnixListener::bind(&pending).context("binding the client socket")?;
    fs::rename(&pending, state.join("urd.sock")).context("publishing the client socket")?;
    log(state, "serving");
    for client in listener.incoming() {
        // A client that disconnects before reading its answer is not an error.
        let _ = ur_protocol::answer(&client.context("accepting a client")?, BUILD_ID);
    }
    Ok(())
}

/// Takes the daemon lock, waiting up to [`LOCK_WAIT`] for another `urd` to exit.
fn take_lock(path: &Path) -> Result<File>;

/// Starts the `ur-hold` beside this executable as a stand-in writing to `dir`.
fn start_stand_in(dir: &Path, detach: bool) -> Result<()>;

/// Appends a line to `urd.log` in the state directory.
fn log(state: &Path, message: &str);
```

`take_lock` opens the file with `create(true).truncate(false).write(true)` and retries `try_lock`
every 50 ms until the deadline, then fails with `another urd holds the daemon lock`.
`start_stand_in` creates `dir`, runs `current_exe().with_file_name("ur-hold")` with `--stay` when
`detach` is false, gives it null standard streams, and hands the `Child` to a thread that waits on
it, so a stand-in that exits at once is reaped. `log` writes
`<unix milliseconds> urd <build identifier> <pid>: <message>`.

### 4. `ur`: modes, registration, install

Files: `Cargo.toml`, `crates/ur/Cargo.toml`, `crates/ur/build.rs`, `crates/ur/src/main.rs`,
`crates/ur/src/service.rs`, `crates/ur/src/client.rs`, `crates/ur/src/install.rs`

- `Cargo.toml`, `[workspace.dependencies]`, each with `default-features = false`: `block2` 0.6.2,
  `objc2` 0.6.5, `objc2-app-kit` 0.3.2, `objc2-foundation` 0.3.2, `objc2-service-management` 0.3.2,
  `rustix` 1, `tempfile` 3.
- `crates/ur/Cargo.toml`:

```toml
[dependencies]
anyhow = { workspace = true, features = ["std"] }
block2 = { workspace = true, features = ["std"] }
mimalloc.workspace = true
objc2 = { workspace = true, features = ["std"] }
objc2-app-kit = { workspace = true, features = ["std", "libc", "NSApplication", "NSResponder", "NSRunningApplication"] }
objc2-foundation = { workspace = true, features = ["std", "NSArray", "NSEnumerator", "NSError", "NSString"] }
objc2-service-management = { workspace = true, features = ["std", "block2", "objc2", "objc2-foundation", "SMAppService"] }
rustix = { workspace = true, features = ["std", "fs", "process"] }
ur-protocol.workspace = true

[dev-dependencies]
tempfile.workspace = true
```

- `crates/ur/build.rs`: the same script as `crates/urd/build.rs`.
- `crates/ur/src/main.rs`: keep the allocator; declare `mod client; mod install; mod service;`;
  add `BUILD_ID`, `BUNDLE_ID`, and `Mode` (see State). `Mode::from_args` maps no argument to
  `Client`, `install`, `register`, and `uninstall` to their modes, and anything else to an error
  naming the three modes. `main` dispatches to `client::run`, `install::install`,
  `install::register`, and `install::uninstall`, prints an error as `ur: {error:#}`, and exits
  with status 1 on one.

```rust
/// Build identifier embedded by the build script.
const BUILD_ID: &str = env!("UR_BUILD_ID");

/// Bundle identifier of `Ur.app`, also the launch agent label.
const BUNDLE_ID: &str = "org.kkestell.ur";
```

- `crates/ur/src/service.rs`: registration of `urd` with `SMAppService`. `Status` implements
  `Display` as `not registered`, `enabled`, `requires approval`, `not found`.

```rust
/// File name of the launch agent plist in `Contents/Library/LaunchAgents`.
const PLIST_NAME: &str = "org.kkestell.ur.plist";

/// How long [`register_again`] keeps retrying a registration that fails after an unregistration.
const REGISTER_RETRY: Duration = Duration::from_secs(5);

/// How long [`unregister`] waits for the completion handler, which launchd calls after ending `urd`.
const UNREGISTER_WAIT: Duration = Duration::from_secs(30);

/// Returns the registration status of `urd`.
pub fn status() -> Status {
    // SAFETY: `status` takes no arguments and may be called from any thread.
    match unsafe { agent().status() } {
        SMAppServiceStatus::Enabled => Status::Enabled,
        SMAppServiceStatus::RequiresApproval => Status::RequiresApproval,
        SMAppServiceStatus::NotFound => Status::NotFound,
        _ => Status::NotRegistered,
    }
}

/// Registers `urd` unless it is enabled, and opens Login Items in System Settings when it requires
/// approval.
pub fn ensure_registered() -> Result<()> {
    if matches!(status(), Status::NotRegistered | Status::NotFound) {
        register()?;
    }
    if status() == Status::RequiresApproval {
        // SAFETY: `openSystemSettingsLoginItems` takes no arguments and may be called from any thread.
        unsafe { SMAppService::openSystemSettingsLoginItems() };
    }
    Ok(())
}

/// Registers `urd` after its executable changed: unregisters it, which ends the running `urd`,
/// then registers it, retrying for up to [`REGISTER_RETRY`].
pub fn register_again() -> Result<()> {
    unregister()?;
    let deadline = Instant::now() + REGISTER_RETRY;
    loop {
        match register() {
            Ok(()) => return Ok(()),
            Err(error) if Instant::now() >= deadline => return Err(error),
            Err(_) => thread::sleep(Duration::from_millis(250)),
        }
    }
}

/// Unregisters `urd` and returns once launchd has ended it. Does nothing when it is not registered.
pub fn unregister() -> Result<()> {
    if matches!(status(), Status::NotRegistered | Status::NotFound) {
        return Ok(());
    }
    let (sender, receiver) = mpsc::channel();
    let handler = RcBlock::new(move |error: *mut NSError| {
        // SAFETY: the handler receives either null or a valid `NSError` that lives for the call.
        let failure = unsafe { error.as_ref() }.map(describe);
        // The receiver is gone only when the wait below timed out.
        let _ = sender.send(failure);
    });
    // SAFETY: the handler is a valid block that takes the one `NSError` pointer argument.
    unsafe { agent().unregisterWithCompletionHandler(&handler) };
    match receiver.recv_timeout(UNREGISTER_WAIT) {
        Ok(None) => Ok(()),
        Ok(Some(failure)) => bail!("unregistering urd: {failure}"),
        Err(_) => bail!("unregistering urd: no answer from launchd"),
    }
}

fn register() -> Result<()> {
    // SAFETY: `registerAndReturnError` takes no arguments and may be called from any thread.
    unsafe { agent().registerAndReturnError() }
        .map_err(|error| anyhow!("registering urd: {}", describe(&error)))
}

fn agent() -> Retained<SMAppService> {
    // SAFETY: the argument is a valid `NSString`.
    unsafe { SMAppService::agentServiceWithPlistName(&NSString::from_str(PLIST_NAME)) }
}

/// Formats an error as its description, domain, and code.
fn describe(error: &NSError) -> String;
```

- `crates/ur/src/client.rs`: the stub client and the running clients.

```rust
/// How long [`quit_running`] waits for a client to exit after `SIGTERM`.
const QUIT_WAIT: Duration = Duration::from_secs(10);

/// Runs the client until it is quit or receives `SIGTERM`.
pub fn run() -> Result<()> {
    service::ensure_registered()?;
    let main_thread = MainThreadMarker::new().context("the client must run on the main thread")?;
    NSApplication::sharedApplication(main_thread).run();
    Ok(())
}

/// Sends `SIGTERM` to every running client other than this process and waits for each to exit.
pub fn quit_running() -> Result<()> {
    let own = rustix::process::getpid();
    let running = NSRunningApplication::runningApplicationsWithBundleIdentifier(
        &NSString::from_str(BUNDLE_ID),
    );
    for application in running {
        let Some(pid) = Pid::from_raw(application.processIdentifier()) else {
            continue;
        };
        if pid == own {
            continue;
        }
        match kill_process(pid, Signal::TERM) {
            Ok(()) => wait_for_exit(pid)?,
            Err(Errno::SRCH) => {}
            Err(error) => return Err(error).context("signalling the running client"),
        }
    }
    Ok(())
}

/// Polls every 50 ms until `test_kill_process(pid)` returns `Errno::SRCH`, for up to [`QUIT_WAIT`].
fn wait_for_exit(pid: Pid) -> Result<()>;
```

- `crates/ur/src/install.rs`: the three modes and the bundle placement.

```rust
/// How long [`register`] waits for this build's `urd` to answer a handshake.
const HANDSHAKE_WAIT: Duration = Duration::from_secs(10);

impl ReplacedBundle {
    fn remove(self) -> io::Result<()> {
        fs::remove_dir_all(self.0)
    }
}

/// Installs the bundle this executable is in as `~/Applications/Ur.app` and restarts `urd` and the
/// client from it.
pub fn install() -> Result<()> {
    let source = own_bundle()?;
    let applications = std::env::home_dir().context("no home directory")?.join("Applications");
    fs::create_dir_all(&applications).context("creating ~/Applications")?;
    let installed = applications.join("Ur.app");

    let replaced = place_bundle(&source, &applications.join(".Ur.staged"), &installed)
        .context("installing the bundle")?;

    let registered = Command::new(installed.join("Contents/MacOS/ur"))
        .arg("register")
        .status()
        .context("running the installed ur")?;
    ensure!(registered.success(), "the installed ur did not register urd");

    client::quit_running()?;
    let opened = Command::new("/usr/bin/open").arg(&installed).status().context("running open")?;
    ensure!(opened.success(), "open could not start the installed client");

    if let Some(replaced) = replaced {
        replaced.remove().context("removing the previous bundle")?;
    }
    Ok(())
}

/// Registers `urd` again and waits for the `urd` of this build to answer.
pub fn register() -> Result<()> {
    service::register_again()?;
    let deadline = Instant::now() + HANDSHAKE_WAIT;
    loop {
        let answer = ur_protocol::handshake();
        if answer.as_ref().is_ok_and(|handshake| handshake.build == BUILD_ID) {
            return Ok(());
        }
        if Instant::now() >= deadline {
            bail!(
                "urd did not answer with build {BUILD_ID}; registration status: {}; last answer: {answer:?}",
                service::status()
            );
        }
        thread::sleep(Duration::from_millis(100));
    }
}

/// Quits the client, unregisters `urd`, and removes the bundle this executable is in.
pub fn uninstall() -> Result<()> {
    let bundle = own_bundle()?;
    client::quit_running()?;
    service::unregister()?;
    fs::remove_dir_all(&bundle).context("removing the bundle")
}

/// Returns the bundle whose `Contents/MacOS` holds this executable.
fn own_bundle() -> Result<PathBuf>;

/// Copies the bundle at `source` to `staging` and moves the copy to `installed`.
///
/// Every file at `installed` afterwards is a new file. A bundle that was at `installed` is intact
/// at `staging`, so processes running from it keep their executables.
fn place_bundle(source: &Path, staging: &Path, installed: &Path) -> io::Result<Option<ReplacedBundle>> {
    if staging.exists() {
        fs::remove_dir_all(staging)?;
    }
    copy_tree(source, staging)?;
    if installed.exists() {
        renameat_with(CWD, staging, CWD, installed, RenameFlags::EXCHANGE)?;
        Ok(Some(ReplacedBundle(staging.to_path_buf())))
    } else {
        fs::rename(staging, installed)?;
        Ok(None)
    }
}

/// Copies the directory `source` and everything in it to `destination`, which must not exist.
fn copy_tree(source: &Path, destination: &Path) -> io::Result<()>;
```

`own_bundle` takes the third ancestor of `std::env::current_exe()` and fails with
`<path> is not in an app bundle` unless it holds `Contents/Info.plist`. `copy_tree` recurses with
`fs::create_dir`, `fs::read_dir`, and `fs::copy`. The staging name does not end in `.app`, so
LaunchServices never sees a second bundle with Ur's identifier.

- Unit tests in `crates/ur/src/install.rs`, see Test plan.

### 5. Bundle files, Makefile targets, and the gate test

Files: `macos/Info.plist`, `macos/org.kkestell.ur.plist`, `Makefile`,
`crates/ur/tests/install_spike.rs`

- `macos/Info.plist`: an XML property list with `CFBundleExecutable` `ur`, `CFBundleIdentifier`
  `org.kkestell.ur`, `CFBundleInfoDictionaryVersion` `6.0`, `CFBundleName` `Ur`,
  `CFBundlePackageType` `APPL`, `CFBundleShortVersionString` `0.1.0`, `CFBundleVersion` `1`,
  `LSMinimumSystemVersion` `13.0` (the first macOS with `SMAppService`), `NSHighResolutionCapable`
  true, and `NSPrincipalClass` `NSApplication`.
- `macos/org.kkestell.ur.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>org.kkestell.ur</string>
	<key>BundleProgram</key>
	<string>Contents/MacOS/urd</string>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<true/>
</dict>
</plist>
```

- `Makefile`: add `bundle install uninstall test-spike` to `.PHONY`, and:

```make
# The identity codesign signs with: the certificate in the login keychain whose name contains this.
SIGN_IDENTITY ?= Apple Development

BUNDLE := target/bundle/Ur.app
INSTALLED := $(HOME)/Applications/Ur.app

# One build identifier per invocation: the commit, whether the tree had uncommitted changes, and
# the time.
BUILD_ID := $(shell git rev-parse --short=12 HEAD 2>/dev/null || echo none)$(shell test -z "$$(git status --porcelain 2>/dev/null)" || echo -dirty)-$(shell date -u +%Y%m%dT%H%M%SZ)

# bundle builds the workspace in release mode with a new build identifier and assembles and signs
# Ur.app in the build directory: each helper executable first, then the bundle.
bundle:
	UR_BUILD_ID=$(BUILD_ID) cargo build --workspace --release --locked
	rm -rf $(BUNDLE)
	mkdir -p $(BUNDLE)/Contents/MacOS $(BUNDLE)/Contents/Library/LaunchAgents
	cp macos/Info.plist $(BUNDLE)/Contents/Info.plist
	cp macos/org.kkestell.ur.plist $(BUNDLE)/Contents/Library/LaunchAgents/org.kkestell.ur.plist
	cp target/release/ur target/release/urd target/release/ur-hold $(BUNDLE)/Contents/MacOS/
	codesign --force --sign "$(SIGN_IDENTITY)" --identifier org.kkestell.ur.urd $(BUNDLE)/Contents/MacOS/urd
	codesign --force --sign "$(SIGN_IDENTITY)" --identifier org.kkestell.ur.ur-hold $(BUNDLE)/Contents/MacOS/ur-hold
	codesign --force --sign "$(SIGN_IDENTITY)" $(BUNDLE)
	codesign --verify --strict $(BUNDLE)

# install installs the bundle as ~/Applications/Ur.app and restarts urd and the client from it.
install: bundle
	$(BUNDLE)/Contents/MacOS/ur install

# uninstall quits the client, unregisters urd, and removes ~/Applications/Ur.app.
uninstall:
	$(INSTALLED)/Contents/MacOS/ur uninstall

# test-spike runs the install spike's gate against the real ~/Applications/Ur.app.
test-spike:
	cargo test -p ur --test install_spike --locked -- --ignored --nocapture
```

  Check the targets without the real identity or a registration: `make bundle SIGN_IDENTITY=-`
  signs ad hoc and must end with `codesign --verify` succeeding; two runs must embed different
  identifiers (`strings -a target/bundle/Ur.app/Contents/MacOS/urd | grep dirty-`).

- `crates/ur/tests/install_spike.rs`: one test, ignored by default, that runs the gate items a
  program can check. It uses `rustix` and `ur_protocol` and these helpers:

```rust
const HANG: Duration = Duration::from_secs(60);

/// The `spike` directory under `ur_protocol::state_dir()`.
fn spike_dir() -> PathBuf;

/// Open both stand-in locks where present, remove the directory, then wait for each lock.
fn clear_spike();

/// One line a stand-in wrote: its number, the stand-in's PID, and the time in Unix milliseconds.
#[derive(Debug, Clone, Copy)]
struct Line { number: u64, pid: i32, millis: u128 }

/// Reads the complete lines the stand-in named `name` (`standin` or `control`) has written.
fn lines(name: &str) -> Vec<Line>;

/// Returns the last complete line once the stand-in's file has one.
fn last_line(name: &str) -> Line;

/// Polls until `probe` succeeds; after `HANG` reports `test hung waiting for {what}` and `launchd_job()`.
fn wait_for<T>(what: &str, probe: impl FnMut() -> Option<T>) -> T;

/// Returns the output of `launchctl print gui/<uid>/org.kkestell.ur`, or its error text.
fn launchd_job() -> String;

/// Returns whether `launchctl print` for the job succeeds.
fn job_is_loaded() -> bool;

/// Runs `make <target>` in the workspace root; panics with `launchd_job()` when it fails.
fn make(target: &str);

/// Checks that the answering `urd` is launchd's job, running from the installed bundle:
/// `launchd_job()` contains `pid = <urd.pid>` and `ps -o comm= -p <urd.pid>` is
/// `~/Applications/Ur.app/Contents/MacOS/urd`.
fn assert_installed_urd(urd: &Handshake);

/// Checks for the same PID and consecutive numbers from `before` through a line written
/// after `since`. Panics when `before` is no longer in the file.
fn assert_uninterrupted(before: Line, since: u128);

/// Checks that the control stand-in that wrote `before` died and a new one took its place: the
/// file gains a line with another PID and `before.pid` no longer exists.
fn assert_disrupted(before: Line);
```

```rust
#[test]
#[ignore = "installs Ur.app and registers a login item; run with `make test-spike`"]
fn install_sequence_keeps_the_stand_in_running() {
    if installed().exists() {
        make("uninstall");
    }
    assert!(!job_is_loaded(), "urd is registered before the first install\n{}", launchd_job());
    assert!(ur_protocol::handshake().is_err(), "a urd answers before the first install");
    clear_spike();

    make("install");
    let mut urd = ur_protocol::handshake().expect("urd answers after the first install");
    assert_installed_urd(&urd);
    let mut builds = vec![urd.build.clone()];

    for _ in 0..3 {
        let stand_in = last_line("standin");
        let control = last_line("control");
        make("install");
        let installed_at = now_millis();
        let next = ur_protocol::handshake().expect("urd answers after an install");
        assert_installed_urd(&next);
        assert_ne!(next.pid, urd.pid, "urd was not restarted");
        assert!(!builds.contains(&next.build), "the install did not produce a new build identifier");
        assert_uninterrupted(stand_in, installed_at);
        assert_disrupted(control);
        builds.push(next.build.clone());
        urd = next;
    }

    let stand_in = last_line("standin");
    kill_process(Pid::from_raw(i32::try_from(urd.pid).unwrap()).unwrap(), Signal::KILL).unwrap();
    let relaunched = wait_for("launchd to start urd again", || {
        ur_protocol::handshake().ok().filter(|next| next.pid != urd.pid)
    });
    assert_installed_urd(&relaunched);
    assert_eq!(relaunched.build, urd.build, "a restart of the same urd changed its build identifier");
    assert_uninterrupted(stand_in, now_millis());

    println!("builds installed: {builds:?}");
    println!("{}", launchd_job());
}
```

  The test leaves `Ur.app` installed for the author's checks in task 6.

### 6. Gate run with the author

Files: `docs/roadmap.md`

This task registers a real login item, signs with the author's key, and opens an app on the
author's screen. Ask the author with AskUserQuestion before the first step, and run it only with
the author present. Collect the author's observations for the steps a program cannot check.

1. Run `make test-spike`. It covers: a first install with nothing installed or registered; three
   more installs, each with a new build identifier and `urd` PID, the stand-in uninterrupted, and
   the control stand-in dead; and `urd` started again by launchd after `SIGKILL`. Ask the author
   which notifications and prompts appeared, and at which install.
2. The author confirms that Login Items in System Settings shows one `Ur` entry, enabled.
3. The author logs out and back in. Then `launchctl print gui/$(id -u)/org.kkestell.ur` shows a
   running job and `nc -U ~/.local/state/ur/urd.sock </dev/null` prints a build identifier and
   PID.
4. Run `make uninstall`. Then `launchctl print gui/$(id -u)/org.kkestell.ur` exits 113,
   `nc -U ~/.local/state/ur/urd.sock </dev/null` fails, and the author confirms Login Items shows
   no `Ur` entry.
5. Note the PID in the last line of `~/.local/state/ur/spike/standin/lines`, run
   `rm -r ~/.local/state/ur/spike`, and confirm `ps -p <pid>` finds no process.
6. Record the result in `docs/roadmap.md` (see Documentation updates) and each gate item's result,
   with the test's printed `launchctl print` output, in the work log.

Fix a defect in this task's code and run the step again. When a gate item fails because of what
`SMAppService`, launchd, or code signing does, stop and report as Failures describes.

## Test plan

No test exists in the workspace, so each case below is new.

- `first_install_moves_a_copy_into_place` (unit, `crates/ur/src/install.rs`): with nothing at the
  installed path, `place_bundle` returns `None`, leaves nothing at the staging path, and the
  installed executable has the source's bytes and mode `0o755`; the source is unchanged. Guards
  install step 1's rename case. Uses `tempfile::tempdir()`.
- `replacing_keeps_the_previous_bundle_until_removed` (unit, same module): with a bundle at the
  installed path and a stale bundle at the staging path, `place_bundle` returns `Some`; the
  installed executable has the new bytes and an inode different from both the old installed file's
  and the source's; the staging path holds the old bundle with its original inode; `remove`
  deletes it. Guards "every installed file is a new file" and that running processes keep their
  executables, which an in-place overwrite or a hard link would break.
- `install_sequence_keeps_the_stand_in_running` (integration, ignored,
  `crates/ur/tests/install_spike.rs`): the task's gate items a program can check, against the real
  installed stack. It needs the login keychain, launchd, and a GUI session, so it runs only through
  `make test-spike` in task 6. Its control assertion (`assert_disrupted`) shows that
  `assert_uninterrupted` detects a stand-in that launchd ends.
- Registration (`service.rs`), the client, and the stub `urd` and `ur-hold` have no headless test:
  their behavior exists only against launchd, and the integration test observes it there.

## Documentation updates

- `docs/roadmap.md`, **Build identifier**: `make install` computes one identifier per invocation
  and passes it to the release build; every other build, including `make lint` and `make test`,
  reports `dev`.
- `docs/roadmap.md`, **Install**: `make uninstall` quits the client, unregisters `urd`, and removes
  the bundle, leaving the state and data directories.
- `docs/roadmap.md`, **Install**: add the notifications and prompts the first install and each
  later install produce, as observed in task 6.
