# Protocol and daemon core (Milestone 1, task 3)

## Goal

`docs/roadmap.md` task 3: create `ur-protocol` and `urd`'s core. When the work is done:

- `ur-protocol` holds the paths, the message types, the line framing, and a blocking client
  connection, as the roadmap's **Paths** and **Protocol** decisions define them.
- `urd` derives its paths from the two roots, takes the daemon lock, binds its socket by rename,
  answers the handshake, serves the client list, and exits with status 0 on `SIGTERM` and `SIGINT`,
  as the **One daemon** and **Stopping `urd`** decisions define them.
- Integration tests that run `urd` in temporary directories show every item of task 3's gate
  (`docs/roadmap.md:339`).
- `make lint` also lints `urd` built for Linux.
- `make install` and `make test-spike` keep working: `ur register` and the spike test speak the new
  handshake, and `urd` still runs the spike's stand-ins when it runs from an app bundle.

`urd` does not use `ur-hold` yet, and has no database. Task 4 adds both.

## Related code

- `docs/roadmap.md:89` — **Paths**: two roots that `urd` and the tests can override, and the five
  paths under them.
- `docs/roadmap.md:173` — **Stopping `urd`**: stop accepting, exit 0 within five seconds.
- `docs/roadmap.md:178` — **One daemon**: exclusive `flock` on `urd.lock`, a ten-second wait, bind at
  a temporary path and rename onto `urd.sock`.
- `docs/roadmap.md:184` — **Protocol**: newline-delimited JSON, the handshake, and the milestone's
  requests. Task 3 implements the handshake and the client list.
- `docs/roadmap.md:80` — `make lint` type-checks `ur-protocol`, `ur-hold`, and `urd` for Linux.
- `docs/roadmap.md:333` — task 3 and its gate.
- `crates/ur-protocol/src/lib.rs:1` — the spike's protocol: `state_dir`, `socket_path`, a one-line
  `<build> <pid>` answer, and `handshake()`. This task replaces all of it.
- `crates/urd/src/main.rs:63` — the spike's `serve`: lock, stand-ins, bind by rename, an accept loop
  that writes the answer. `crates/urd/src/main.rs:81` — `take_lock`, which already waits ten seconds
  and is kept. `crates/urd/src/main.rs:102`, `:124` — the stand-ins. `crates/urd/src/main.rs:154` —
  `log`, which appends to `urd.log`.
- `crates/ur/src/install.rs:66` — `register()`, which polls `ur_protocol::handshake()` for this
  build's `urd`.
- `crates/ur/tests/install_spike.rs:12`, `:35`, `:39`, `:51`, `:72`, `:104` — the live install test's
  uses of `ur_protocol::Handshake`, `handshake()`, and `state_dir()`.
- `crates/ur-hold/tests/holder.rs:22` — the integration-test conventions to follow: temporary
  directories from `tempfile::Builder::new().prefix("ur-").tempdir_in("/tmp")`, `rustix` for
  signals, a guard that kills processes when dropped.
- `Makefile:14` — `lint`. `AGENTS.md` — **Checks**.
- `.agents/reviews/roadmap-pressure-test.md` findings 3, 9, 11, 19 and
  `.agents/reviews/roadmap-pressure-test-astra.md` finding 10 — the findings on the lock, the client
  list, socket paths, and readiness. The roadmap's decisions answer them; the tests below cover the
  ones that are `urd` behavior: the reply PID is checked against the launched process, the signal
  exits are handled exits with status 0, and the losing `urd` leaves the winner serving.

Checked on this Mac in a scratch copy of the workspace, with the design below: the seven gate tests
pass in 10.2 s; `SIGTERM` and `SIGINT` exits take under 2 ms; the second `urd` serves 160 ms after
the first exits; `cargo clippy -p urd --target x86_64-unknown-linux-gnu` passes once `mimalloc` is a
macOS-only dependency; the release `urd` is 990 KB (the spike's is 691 KB); each message
serializes to the JSON under Decisions.

## Decisions

### Wire format, protocol version 1

One JSON object per line, UTF-8, ended by `\n`. A line is at most 1 MiB including its line feed.

| Direction | Line |
| --- | --- |
| client, first line | `{"protocol":1,"name":"ur","build":"<id>","pid":123}` |
| `urd`, first line | `{"type":"welcome","protocol":1,"build":"<id>","pid":456}` |
| `urd`, first line, refusing | `{"type":"error","message":"<text>"}`, then `urd` closes the connection |
| client, request | `{"id":7,"type":"list_clients"}` |
| `urd`, response | `{"id":7,"type":"clients","clients":[{"name":"ur","build":"<id>","pid":123}]}` |

- **The hello and its reply have this shape in every protocol version.** A later version may add
  fields, which readers ignore. So `urd` can read the `protocol` of any client, and a client can read
  any `urd`'s refusal.
- **`urd` refuses** a hello whose `protocol` is not its own with the message
  `client speaks protocol <n>, urd speaks protocol 1`, and a first line that is not a hello with
  `invalid hello: <parse error>`.
- **Each request carries an `id` the client chooses, and each response carries the `id` of its
  request.** Task 4's watch and subscribe requests answer with many responses on one connection, and
  the `id` tells them apart.
- **A line after the handshake that is not a request ends the connection.** Client and `urd` speak
  the same version by then, so such a line is a bug. `urd` writes one log line and closes.
- **The client list holds one entry per connection that has completed the handshake**, including the
  one that asks. `urd` adds the client before it writes the welcome, so a client that has its
  welcome is in every later list. `urd` removes the client when its connection ends. `pid` is the
  value the client sent.

### `ur-protocol`

- **Dependencies: `serde` (with `derive`) and `serde_json`.** They are what Rust programs use for
  JSON. Cost: `serde_derive` brings `syn`, `quote`, and `proc-macro2` into the build; the runtime
  crates are `serde_core`, `itoa`, `memchr`, and `zmij`. The message types derive `Serialize` and
  `Deserialize`; that is the crate's purpose, so the types are public as they are.
- **`Paths` lives here**, because `urd`, `ur`, and the tests all need the socket path. The roots
  come from `UR_STATE_DIR` and `UR_DATA_DIR` when set and not empty, and otherwise are
  `~/.local/state/ur` and `~/.local/share/ur`. `Paths::new` takes the roots directly, for tests that
  run in the test process.
- **`Connection` is a blocking client.** `connect` uses a one-second handshake read timeout so a
  caller that polls for `urd` is not held by a process that accepts and does not answer. Tests pass
  the handshake timeout to `connect_with_timeout`. Later reads wait without a limit.
- **Errors are `std::io::Error`**, as in `ur-hold`. A refusal is `Unsupported` carrying `urd`'s
  message, the kind `Holder::open` uses for an unknown format version. A malformed, unterminated, or
  over-long line is `InvalidData`. A missing socket is `NotFound` and a socket file no `urd` listens
  on is `ConnectionRefused`, as the system reports them.

### `urd`

- **Threads and blocking I/O, no async runtime.** One thread accepts, one thread per connection
  reads requests and writes responses, one thread waits for signals, and the main thread waits for
  the first of a signal or a failed accept. `ur_hold::Follower` and SQLite are blocking, so a runtime
  would run task 4's work on blocking threads regardless. Zellij's server has this shape. The
  alternative, `tokio`, costs about ten more crates and gives nothing at the scale of one user's
  clients and holders.
- **Signals through `signal-hook`** (`signal_hook::iterator::Signals`, feature `iterator`). It is the
  crate Rust daemons use for this and needs no `unsafe` here. Cost: `signal-hook`,
  `signal-hook-registry`, and `errno`.
- **Start order.** Resolve the paths; create the state directory; open the log; take the lock;
  register `SIGTERM` and `SIGINT`; start the stand-ins when in a bundle; bind and publish the
  socket; log `serving`; start the accept and signal threads; wait.
- **The state directory has mode `0700`.** `urd` creates it with that mode and sets that mode on
  every start, so only the user can reach `urd.sock`.
- **`urd` tries the lock once.** On contention it logs `waiting for the daemon lock` and blocks in
  `flock` on another thread. If the lock wait (ten seconds by default) expires, `urd` logs
  `another urd holds the daemon lock` and exits with status 1. A waiting `urd` has not registered
  its signals, so `SIGTERM` ends it by the default action.
- **The socket's temporary path is `urd.sock.new`** in the state directory. Only the lock holder
  binds, so one fixed name is enough. `urd` removes a leftover `urd.sock.new` before binding. It
  leaves `urd.sock` in place when it exits: the next `urd` replaces it by rename, which is the same
  path a killed `urd` takes.
- **Stopping.** On the first `SIGTERM` or `SIGINT` the main thread logs `stopping on signal <n>` and
  returns, and the process exits with status 0. Exit closes the listener and every connection.
  Task 4 puts its database flush before the return.
- **A failed `accept` ends `urd`** with a log line and status 1. launchd starts it again.
- **The log** keeps its line format, `<unix milliseconds> urd <build> <pid>: <message>`, appended to
  `urd.log`. `urd` writes `serving`, `stopping on signal <n>`, `dropping a client: <error>`, and the
  error that ends it. An error before the log is open goes to standard error.
- **`mimalloc` is a macOS-only dependency of `urd`**, and the allocator is set under
  `#[cfg(target_os = "macos")]`. Its build compiles C, and this Mac has no C compiler for Linux, so
  the Linux lint cannot build it. Linux builds use the system allocator.
- **The stand-ins stay, and start only when `urd` runs from an app bundle**: when
  `std::env::current_exe()` ends with `Contents/MacOS/urd`. `make test-spike` is the live check of
  the install code and reads their files. A `urd` run from the build directory by a test starts
  none, so an interrupted test run leaves no process behind.
- **`ur register` connects with the name `ur-register`**, and the spike test with `install-spike`.
  The name `ur` is the desktop client's.

## Check your assumptions

None.

## Test plan

No test reaches the new code: `urd` has no tests, and `ur-protocol`'s one test,
`rejects_malformed_handshakes`, covers the `parse` function this task deletes, so it goes with it.

Integration tests are in `crates/urd/tests/daemon.rs`. Each makes a temporary directory with
`tempfile::Builder::new().prefix("ur-").tempdir_in("/tmp")`, uses `<tmp>/state` and `<tmp>/data` as
the roots, and runs `env!("CARGO_BIN_EXE_urd")` with `UR_STATE_DIR` and `UR_DATA_DIR` set. A guard
kills and reaps each `urd` when dropped. A test learns that a `urd` serves by connecting until the
welcome's `pid` equals the PID of the process it launched. A 60 s hang guard bounds each wait.
Clients use `ur_protocol::Connection::connect_with_timeout` with that guard unless noted.

| Gate item (`docs/roadmap.md:339`) | Test |
| --- | --- |
| protocol version, build identifier, PID of the launched process | `handshake_reports_protocol_build_and_pid` |
| a different protocol version gets an error and is disconnected | `client_with_another_protocol_version_is_refused` |
| the client list shows name, build identifier, PID | `client_list_shows_each_connected_client` |
| a second `urd` blocks while the first serves, then takes over | `second_urd_takes_over_when_the_first_exits`, `waiting_take_tries_the_lock_once` (unit) |
| a second `urd` exits with an error only after its lock wait | `second_urd_gives_up_when_the_lock_stays_held` |
| serves over a socket file from a killed `urd` | `urd_serves_over_a_socket_left_by_a_killed_urd` |
| status 0 on `SIGTERM` and `SIGINT` | `urd_exits_with_status_0_on_sigterm_and_sigint` |

- `handshake_reports_protocol_build_and_pid`: the welcome has `protocol` equal to
  `ur_protocol::PROTOCOL`, `build` `dev`, and `pid` equal to the child's PID. The state directory's
  mode is `0700`. Serving at `<tmp>/state/urd.sock` also shows the roots are overridden.
- `client_with_another_protocol_version_is_refused`: over a plain `UnixStream`, the test writes a
  hello with `protocol` `PROTOCOL + 1`. It reads one `HelloReply::Error` whose message names both
  versions, then end of file. The same for the first line `not json\n`, whose message starts with
  `invalid hello`. Afterwards a `Connection` connects and lists one client, itself: the refused
  connections are not in the list and `urd` still serves.
- `client_list_shows_each_connected_client`: connection `a` with build `build-a` and connection `b`
  with build `build-b`. `a` sends `list_clients` with `id` 9 and receives a response with `id` 9
  whose clients are exactly `a` and `b`, each with its name, its build, and the test process's PID.
  The test drops `b` and requests lists from `a` until only `a` remains.
- `second_urd_takes_over_when_the_first_exits`: connect to the first `urd`, start the second with
  the hang guard as its lock wait, and wait for the second's `waiting for the daemon lock` log
  line. The first still answers `list_clients` and welcomes a new connection with its PID, and
  the second has not exited. Send `SIGTERM` to the first, wait for status 0, then connect and
  check the second's PID.
- `waiting_take_tries_the_lock_once` (unit, `lock.rs`): hold the lock until the contender's
  `waiting` callback signals the test. Check the contender has not returned, drop the first lock
  and join the contender. A thread-local counter records exactly one `try_lock` in the contender.
- `second_urd_gives_up_when_the_lock_stays_held`: with the first `urd` serving, start a second with
  `--lock-wait 200`. It exits with status 1 no sooner than 200 ms later. `urd.log` has a line ending
  ` <second's PID>: another urd holds the daemon lock`. A new connection is still welcomed with the
  first's PID.
- `urd_serves_over_a_socket_left_by_a_killed_urd`: the test sends `SIGKILL` to a serving `urd` and
  reaps it. Connecting fails with `ConnectionRefused`, which shows the socket file remains. The test
  binds and drops a `UnixListener` at `<tmp>/state/urd.sock.new`, which leaves that file too. A
  second `urd` serves with its own PID.
- `urd_exits_with_status_0_on_sigterm_and_sigint`: for each signal, with one client connected and
  idle, the test sends the signal. `ExitStatus::code()` is `Some(0)`, which a death by the signal's
  default action is not; the client's `receive` returns `None`.

Unit tests in `ur-protocol`:

- `messages_have_their_wire_form` (`message.rs`): each line in the Decisions table serializes to
  exactly that text and parses back to the same value, and a hello with an unknown field and
  `protocol` 2 parses. Guards the handshake's shape, which an `ur register` of one build and a `urd`
  of another both depend on during an install.
- `read_message_rejects_malformed_lines` (`frame.rs`): two lines read as two messages and then
  `None`; a line without its line feed, a line that is not JSON, a request with an unknown `type`,
  and a line of 1 MiB + 1 bytes each fail with `InvalidData`.
- `paths_derive_from_the_two_roots` (`paths.rs`): with roots `/s` and `/d`, the five paths are
  `/s/urd.sock`, `/s/urd.lock`, `/s/holders`, `/s/urd.log`, and `/d/ur.db`. The private `resolve`
  gives `<home>/.local/state/ur` and `<home>/.local/share/ur` when neither variable is set, uses a
  set variable as given, treats an empty one as unset, and fails when a default is needed and there
  is no home directory. It is a unit test of `resolve` because a test cannot set environment
  variables for its own process safely.
- `connect_reports_a_refusal_as_unsupported` (`connection.rs`): the test binds a listener in a
  temporary directory and a thread answers the hello with `{"type":"error","message":"no"}`.
  `connect_with_timeout` fails with `Unsupported` and the message `no`. The integration tests cannot reach this:
  `Connection` always sends this build's version, which `urd` accepts.
- `connect_gives_up_on_a_silent_urd` (`connection.rs`): the listener accepts and holds the
  connection without answering until the test drops a channel sender or the hang guard fires.
  `connect_with_timeout` with a 200 ms handshake timeout returns `WouldBlock` or `TimedOut` no
  sooner than 200 ms after the call began.

## Implementation plan

Each task ends with `make lint` and `make test` passing. `make` passes `--locked`, so after a change
to a `Cargo.toml` run `cargo build --workspace` once without it.

### 1. `ur-protocol`

Files: `Cargo.toml`, `crates/ur-protocol/Cargo.toml`, `crates/ur-protocol/src/lib.rs`,
`crates/ur-protocol/src/message.rs`, `crates/ur-protocol/src/frame.rs`,
`crates/ur-protocol/src/paths.rs`, `crates/ur-protocol/src/connection.rs`

- `Cargo.toml`, `[workspace.dependencies]`:

```toml
serde = { version = "1.0.230", default-features = false }
serde_json = { version = "1.0.157", default-features = false }
signal-hook = { version = "0.4.6", default-features = false }
```

- `crates/ur-protocol/Cargo.toml`:

```toml
[dependencies]
serde = { workspace = true, features = ["derive", "std"] }
serde_json = { workspace = true, features = ["std"] }

[dev-dependencies]
tempfile.workspace = true
```

- `lib.rs`: crate documentation that says what the crate holds and shows a client connecting and
  listing clients. It declares the four private modules and re-exports the public items below with
  `#[doc(inline)]`. The spike's `Handshake`, `state_dir`, `socket_path`, `answer`, `handshake`, and
  `parse` are deleted.
- The public API:

```rust
// message.rs
/// The protocol version this build speaks.
pub const PROTOCOL: u32 = 1;

/// The first line a client sends.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Hello { pub protocol: u32, pub name: String, pub build: String, pub pid: u32 }

/// What `urd` reports about itself in the handshake.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Welcome { pub protocol: u32, pub build: String, pub pid: u32 }

/// The first line `urd` sends.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum HelloReply { Welcome(Welcome), Error { message: String } }

/// One connected client.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClientInfo { pub name: String, pub build: String, pub pid: u32 }

/// One request from a client.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Request { pub id: u64, #[serde(flatten)] pub body: RequestBody }

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RequestBody { ListClients }

/// One response from `urd`, carrying the `id` of its request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Response { pub id: u64, #[serde(flatten)] pub body: ResponseBody }

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ResponseBody { Clients { clients: Vec<ClientInfo> } }

// frame.rs
/// The longest line either side accepts, including its line feed.
pub const MAX_LINE: usize = 1 << 20;
/// Writes `message` as one line, with one `write_all`.
pub fn write_message<T: Serialize>(writer: impl Write, message: &T) -> io::Result<()>;
/// Reads one line and parses it. `Ok(None)` at end of input before any byte of a line.
pub fn read_message<T: DeserializeOwned>(reader: impl BufRead) -> io::Result<Option<T>>;

// paths.rs
/// The state and data directories and the paths in them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Paths { /* state, data */ }

impl Paths {
    pub fn new(state: impl Into<PathBuf>, data: impl Into<PathBuf>) -> Self;
    /// Reads `UR_STATE_DIR` and `UR_DATA_DIR`, with the defaults under the home directory.
    pub fn from_env() -> io::Result<Self>;
    pub fn state(&self) -> &Path;
    pub fn data(&self) -> &Path;
    pub fn socket(&self) -> PathBuf;    // <state>/urd.sock
    pub fn lock(&self) -> PathBuf;      // <state>/urd.lock
    pub fn holders(&self) -> PathBuf;   // <state>/holders
    pub fn log(&self) -> PathBuf;       // <state>/urd.log
    pub fn database(&self) -> PathBuf;  // <data>/ur.db
}

// connection.rs
/// A connection to `urd` that has completed the handshake.
#[derive(Debug)]
pub struct Connection { /* BufReader<UnixStream>, Welcome */ }

impl Connection {
    /// Connects to `socket` and sends a hello with this build's `PROTOCOL` and this process's PID.
    pub fn connect(socket: impl AsRef<Path>, name: &str, build: &str) -> io::Result<Self>;
    /// Uses `handshake` for the read timeout instead of the one-second default.
    pub fn connect_with_timeout(socket: impl AsRef<Path>, name: &str, build: &str, handshake: Duration) -> io::Result<Self>;
    /// What `urd` reported in the handshake.
    pub fn urd(&self) -> &Welcome;
    pub fn send(&mut self, request: &Request) -> io::Result<()>;
    /// The next response, or `None` once `urd` has closed the connection.
    pub fn receive(&mut self) -> io::Result<Option<Response>>;
}
```

- `read_message`: `reader.by_ref().take(MAX_LINE as u64).read_until(b'\n', &mut line)`. An empty
  line buffer is `Ok(None)`. A buffer that does not end in `\n` is `InvalidData`, which covers both
  an over-long line and end of input mid-line. Otherwise `serde_json::from_slice`, whose error
  converts to `io::Error` with kind `InvalidData`.
- `Paths::from_env` calls a private
  `resolve(state: Option<OsString>, data: Option<OsString>, home: Option<&Path>)` with
  `std::env::var_os` and `std::env::home_dir`.
- `Connection::connect` calls `connect_with_timeout` with `HANDSHAKE_TIMEOUT` (one second).
  Connect; set the read timeout (zero returns `InvalidInput`); write the hello; read a
  `HelloReply`. `Welcome` clears the timeout and returns the connection. `Error` returns
  `Unsupported` with the message. End of input returns `UnexpectedEof`.
- Write the unit tests in the Test plan.

### 2. `urd`

Files: `crates/urd/Cargo.toml`, `crates/urd/src/main.rs`, `crates/urd/src/lock.rs`,
`crates/urd/src/log.rs`, `crates/urd/src/server.rs`, `crates/urd/src/stand_in.rs`

- `crates/urd/Cargo.toml`:

```toml
[dependencies]
anyhow = { workspace = true, features = ["std"] }
libc.workspace = true
signal-hook = { workspace = true, features = ["iterator"] }
ur-protocol.workspace = true

# mimalloc compiles C, which the Linux lint on macOS has no compiler for.
[target.'cfg(target_os = "macos")'.dependencies]
mimalloc.workspace = true

[dev-dependencies]
rustix = { workspace = true, features = ["std", "process"] }
tempfile.workspace = true
```

- `lock.rs`: `take(path: &Path, wait: Duration, waiting: impl FnOnce()) -> Result<File>` tries
  `try_lock` once. On `WouldBlock` call `waiting` and run `File::lock` on a thread that sends the
  file or error over a channel. `recv_timeout(wait)` bounds the wait. On timeout the daemon exits,
  ending the thread.
- `log.rs`: `Log`, a cloneable handle on `urd.log` opened once with `create` and `append`.
  `Log::open(path) -> io::Result<Log>` and `Log::line(&self, message: &str)`, which writes the line
  format under Decisions with one `write_all` and falls back to standard error when the write fails.
- `stand_in.rs`: `TICK`, `stand_in` (renamed `run`), and `start_stand_in` moved from `main.rs`.
  `start_all(state: &Path) -> Result<()>` returns at once unless `std::env::current_exe()` ends with
  `Contents/MacOS/urd`, and otherwise starts `spike/standin` detached and `spike/control` not, as
  `serve` does now.
- `server.rs`:
  - `bind(paths: &Paths) -> Result<UnixListener>`: remove `<state>/urd.sock.new`, ignoring
    `NotFound`; bind there; rename onto `paths.socket()`.
  - `serve(listener: &UnixListener, log: &Log) -> io::Error`: owns the client list, a
    `Mutex<Clients>` in an `Arc`, where `Clients` holds a counter and a
    `BTreeMap<u64, ClientInfo>`. It accepts in a loop, starts a thread per connection, and returns
    the first `accept` error. A connection thread that ends with an error logs
    `dropping a client: <error>`.
  - One connection: read a `Hello` with `read_message`. End of input ends the connection quietly.
    A hello of another `protocol`, or an `InvalidData` error, gets the `HelloReply::Error` under
    Decisions, and the connection ends. Otherwise add the client under a new key, holding a guard
    that removes it when dropped; write the `Welcome` with `PROTOCOL`, `BUILD_ID`, and
    `std::process::id()`; then for each `Request` until end of input write its `Response`.
    `ListClients` answers with the map's values. A read or parse error ends the connection.
- `main.rs`: the module doc comment describes the daemon. `GLOBAL` is under
  `#[cfg(target_os = "macos")]`. No arguments run the daemon with `LOCK_WAIT` (ten seconds);
  `--lock-wait <milliseconds>` sets its wait. `stand-in [--stay] <directory>` runs
  `stand_in::run`. Invalid arguments print the usage line and the program
  exits with status 2. The daemon follows the start order under Decisions:
  - `Paths::from_env()`; `DirBuilder::new().recursive(true).mode(0o700).create(paths.state())`, then
    `fs::set_permissions` to `0o700`; `Log::open(&paths.log())`. A failure so far prints
    `urd: <error>` to standard error and exits with status 1. Every later error is logged and exits
    with status 1.
  - `lock::take(&paths.lock(), lock_wait, || log.line("waiting for the daemon lock"))`. The
    accept thread holds the lock while it can serve.
  - `Signals::new([SIGTERM, SIGINT])`.
  - `stand_in::start_all(paths.state())`, `server::bind(&paths)`, log `serving`.
  - An `mpsc` channel with two senders. One thread runs `server::serve` and sends the error it
    returns. One thread sends the first value of `signals.forever()`. The main thread receives one
    message: a signal logs `stopping on signal <n>` and exits with status 0; an accept error logs
    `accepting a client: <error>` and exits with status 1.
- Write `crates/urd/tests/daemon.rs` as the Test plan describes.

### 3. `ur` and the spike test

Files: `crates/ur/src/install.rs`, `crates/ur/tests/install_spike.rs`

- `install.rs`, `register()`: resolve `Paths::from_env()` once before the loop. Each pass calls
  `Connection::connect(paths.socket(), "ur-register", BUILD_ID)` and maps it to the `Welcome` from
  `urd()`. The pass succeeds when that welcome's `build` is `BUILD_ID`; the failure message prints
  the last result as it does now.
- `install_spike.rs`: a local `handshake() -> io::Result<Welcome>` connects with the name
  `install-spike` and build `test` to `Paths::from_env()`'s socket with `HANG` as the handshake
  timeout and returns the welcome. It replaces each `ur_protocol::handshake()`. `Handshake` becomes
  `Welcome`. `spike_dir()` returns `Paths::from_env().unwrap().state().join("spike")`.

### 4. Makefile and the bundle check

Files: `Makefile`

- `lint`: add `-p urd` to the Linux Clippy command, and name the daemon in the target's comment.
- Check: `make bundle SIGN_IDENTITY=-`, then run `target/bundle/Ur.app/Contents/MacOS/urd` in the
  background with `UR_STATE_DIR` and `UR_DATA_DIR` set to directories under a new `/tmp` directory.
  `spike/standin/lines` and `spike/control/lines` in that state directory grow, and `urd.log` has a
  `serving` line. `kill` that `urd` by PID: it exits with status 0 and the log has
  `stopping on signal 15`. Remove the directory, which ends the stand-ins.
- `make test-spike` registers a login item, so the author runs it.

## Documentation updates

- `docs/roadmap.md`, **Paths**: `UR_STATE_DIR` and `UR_DATA_DIR` override the two roots, and the
  state directory has mode `0700`.
- `docs/roadmap.md`, **One daemon**: the temporary socket path is `urd.sock.new`.
- `docs/roadmap.md`, **Protocol**: the table of lines from Decisions, the 1 MiB line limit, that the
  hello and its reply keep their shape in every protocol version, and that each response carries
  the `id` of its request.
- `AGENTS.md`, **Checks**: `make lint` also checks `urd` for Linux.
