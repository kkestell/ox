# Roadmap

## Ur

Ur is a desktop app for running coding agents. It drives existing agent
harnesses (Claude Code, Pi, and `agy`) in place of a terminal: the user adds
project directories as workspaces, starts sessions in them, and works with each
agent through a native window that shows the conversation, every tool call and
thinking block, and the approvals and questions the agent raises.

The agents run in a per-user daemon, `urd`, not in the window. Clients attach
to `urd` over a Unix socket, so closing the app leaves every agent working, and
the app posts a system notification when a turn ends or an agent waits on the
user. The daemon itself can be upgraded and restarted while agents run: each
harness process lives under a small holder process that outlives `urd`, and a
new `urd` adopts the holders it finds.

The planned product:

- Sessions grouped by workspace in a sidebar, newest activity first. Each
  session has a harness, model, effort, and permission mode (ask for each tool
  call, or allow all).
- A composer that sends text and images. A message sent during a turn reaches
  the agent at once, steered into the running turn where the harness supports
  it. Typing `/` lists the harness's commands and the user's skills.
- A transcript that keeps every tool call and thinking block as its own
  collapsible row, including nested subagent activity.
- Approvals and questions answered in place of the composer.
- Idle sessions park: their harness exits, and the next message resumes the
  saved conversation. Archived sessions keep their transcripts.
- One app bundle on macOS holding the client and `urd`, which registers `urd`
  to run at login. On Linux, `urd` runs as a systemd user service.

Ur is written in Rust. The client uses GPUI Kit and runs on macOS and Linux.
Ur succeeds Ox, an earlier Go app, which stays in use until Ur replaces it.

## Milestone 1: an upgradable stack

Milestone 1 builds the process structure that the rest of Ur stands on and
proves that it can be upgraded live. One `make install` builds the latest code,
installs it, and restarts the client and the daemon. The holders keep running
through the upgrade, along with the processes they hold, and the new daemon
adopts them.

Holders in this milestone run a test program in place of an agent harness.
Harnesses, sessions, and the conversation UI come in later milestones.

### Processes

| Program | Role | Lifetime |
| --- | --- | --- |
| `ur` | Desktop client, built with GPUI Kit. Connects to `urd` over a Unix socket. Also performs the install steps that must run from the app bundle. | Started by the user. Quitting it leaves `urd` and the holders running. |
| `urd` | Per-user daemon. Owns the database, starts and adopts holders, serves clients. | A launch agent on macOS (a systemd user service on Linux), started at login and again after any exit. |
| `ur-hold` | Holder for one child process. Owns the child's input, its retained output, and its exit record. | Started by `urd`, one per child. Runs until its child exits, independently of `urd`. |
| `ur-ticker` | Test child for this milestone. Prints numbered lines at a fixed interval, echoes its input, and exits on command. | Held by an `ur-hold`. |

### Decisions

**Name.** Ur runs beside Ox on the same Mac under its own names: the bundle
`Ur.app`, the bundle identifier and launch agent label `org.kkestell.ur`, and
the directories `~/.local/state/ur` and `~/.local/share/ur`. Scripts and tests
find processes by PID, socket, or launch agent label.

**Repository.** One Cargo workspace, edition 2024, with four crates:

```
ur/
  Cargo.toml          workspace, shared lints and profiles
  Makefile
  crates/
    ur-protocol/      client and urd message types and framing
    urd/              daemon
    ur-hold/          holder binary, the holder library urd uses, and ur-ticker
    ur/               desktop client and install steps
  macos/              Info.plist, launch agent plist, icon
  linux/              systemd user unit
  docs/
```

`make lint` runs `cargo fmt --check` and Clippy with every warning an error,
using the compiler and Clippy lints set in the workspace `Cargo.toml`, and
type-checks `ur-protocol`, `ur-hold`, and `urd` for Linux. `make test` runs the
workspace tests. `make test-load` runs the test executables many at a time,
for many rounds, on busy cores. `make test-skip-adoption` checks that the
restart test hangs when `urd` skips adoption. `make format` applies `rustfmt`.

Test-only behavior, such as a deliberately broken build used to prove a test can
fail, is selected with a custom `--cfg` flag, so no Cargo feature, including
`--all-features`, can enable it.

**Paths.** Every path derives from two roots. `UR_STATE_DIR` overrides
`~/.local/state/ur` and `UR_DATA_DIR` overrides `~/.local/share/ur`. Empty
values use the defaults. `urd` sets the state and data directories' modes to
`0700` on every start. Tests run a complete stack in temporary directories
under `/tmp`.

| Path | Contents |
| --- | --- |
| `~/.local/state/ur/urd.sock` | Client socket |
| `~/.local/state/ur/urd.lock` | Daemon lock |
| `~/.local/state/ur/holders/<id>/` | One holder's directory |
| `~/.local/state/ur/urd.log` | Daemon log |
| `~/.local/share/ur/ur.db` | SQLite database |

A Unix socket path is at most 103 bytes on macOS. Holder IDs are 8 lowercase
base32 characters, which keeps every socket path in the installed stack and in
the tests within that limit.

**The holder is a separate small binary.** One `ur-hold` runs per child, so it
depends only on the Rust standard library and `libc`: no async runtime, no
SQLite, no GPUI, and the system allocator. It starts its child, records what
happens, and serves input and control. It holds no product logic.

**Holder directory.** Each holder owns one directory, and the directory is the
whole interface between a holder and `urd`. In version 1 the directory has mode
`0700`, numbers are unpadded decimal, and `\n` denotes a line feed:

- `version`: `1\n`.
- `build`: the build identifier of the `ur-hold` that wrote the directory, then `\n`.
- `lock`: empty, exclusively locked with `flock` by the holder for its whole life.
  The descriptor is close-on-exec, so the child never holds it.
- `pid`: the holder's process ID, then `\n`.
- `child`: the child's process ID, then `\n`.
- `in`: a Unix socket. Bytes written to it go to the child's standard input.
- `ctl`: a Unix socket for control. A connection receives the current end
  offset of the output at once and each new end offset after the holder writes
  it, as `<offset>\n`. `close\n` closes the child's input after forwarding
  bytes already written to `in`. `stop\n` sends `SIGTERM` and, if the child
  is still running after the kill delay (five seconds by default, which tests
  can set), `SIGKILL`. Other commands and lines longer than 16 bytes cause the
  holder to drop the connection.
- `out-<offset>`: the child's standard output and standard error, in one
  stream, stored in segments named by the offset of their first byte. An offset
  is a byte count from the child's first byte and never resets. The holder
  creates `out-0` before publication and starts a new segment when the current
  one reaches a size limit (default 256 KiB), which tests can set. A segment
  is closed once a later segment or the `exit` record
  exists.
- `exit`: `code <status>\n` or `signal <number>\n`, then `end <offset>\n`.
  The holder writes `exit.tmp` after the child exits and its output reaches
  end of file, or once the output grace (one second by default, which tests
  can set) has passed since the child exited if a descendant keeps the output
  open. It renames the file into place before releasing its lock.

**Holder start.** `urd` runs `ur-hold` with an ID not already in the database.
The holder closes every descriptor above 2, calls `setsid`, takes the lock,
writes its files, binds `in` and `ctl`, and starts the child, all in
`holders/.start-<id>`. Then it renames the directory to `holders/<id>`,
which publishes it. `urd` reports success after storing the published holder.
If `urd` starts during a holder start, it adopts the holder once published.
`urd` removes an unlocked `.start-` directory or one without a lock file.
This clears both failed starts and interrupted deletions: `urd` renames a
finished directory back to `.start-<id>` before deleting its files.

**Holder status.** A published holder whose lock is held is running. One whose
lock is free has exited if it has an `exit` record, read after taking the lock,
and was lost otherwise.

**The holder format is a compatibility contract.** A holder started by one
build can still be running when a later build of `urd` starts. Every build of
`urd` adopts holders of every format version it has shipped. A format version
has shipped once `make install` has installed it. The format changes only by
adding a new version. A fixture directory of the first format, written by hand
from this specification, stays in the tests for as long as that version is
supported.

**Draining output.** `urd` connects to each holder's `ctl` and reads output from
the segments up to each end offset it receives. It stores output in SQLite with
the offset stored through, in one transaction. It removes closed segments that
end at or before that offset. Once `exit` appears, `urd` reads output up to the
end offset in the record. After storing the last output it stores the exit
record in a separate transaction that requires the stored offset to equal the
record's end. Only then does it remove the directory. For a lost holder,
`urd` stores the output its segments hold and the status lost, and removes the
directory. On startup, `urd` removes directories whose final status is already
stored and resumes every other holder from its stored offset, so stored output
has no gaps and no duplicates. It logs and leaves a directory it cannot open.
A running row without a directory becomes lost.

**Leaving the service's process tree.** `ur-hold` calls `setsid` at start, so
launchd does not end it with `urd`'s process group. On Linux, the systemd unit
sets `KillMode=process`, so stopping the service ends only `urd`.

**Stopping `urd`.** On `SIGTERM` or `SIGINT`, `urd` stops accepting clients,
finishes its pending database writes, and exits with status 0 within launchd's
five-second exit timeout. Holders keep running. A holder ends only when its
child exits or a client asks `urd` to stop it.

**One daemon.** `urd` holds an exclusive `flock` on `urd.lock` until it exits. A
second `urd` waits up to ten seconds for the lock and exits with an error if it
does not get it. The lock holder removes any leftover `urd.sock.new`, binds
its listening socket there, and renames it onto `urd.sock`, replacing any
socket file left by an earlier `urd`. A `urd` that finds the lock held logs
that it is waiting and blocks in `flock`. Tests can set the wait.

**Protocol.** Clients and `urd` exchange one UTF-8 JSON object per line over
`urd.sock`. A line is at most 1 MiB including its final `\n`. Output bytes
travel base64-encoded. Protocol version 1 starts with a handshake:

| Direction | Line |
| --- | --- |
| client, first line | `{"protocol":1,"name":"ur","build":"<id>","pid":123}` |
| `urd`, first line | `{"type":"welcome","protocol":1,"build":"<id>","pid":456}` |
| `urd`, refusing | `{"type":"error","message":"<text>"}`, then `urd` closes the connection |
| client, request | `{"id":7,"type":"list_clients"}` |
| `urd`, response | `{"id":7,"type":"clients","clients":[{"name":"ur","build":"<id>","pid":123}]}` |
| client | `{"id":1,"type":"watch_holders"}` |
| `urd`, first | `{"id":1,"type":"holders","holders":[<entry>, ...]}` |
| `urd`, each change | `{"id":1,"type":"holder","holder":<entry>}` |
| client | `{"id":2,"type":"start_holder","args":["--interval","20"]}` |
| `urd` | `{"id":2,"type":"started","holder":<entry>}` |
| client | `{"id":3,"type":"stop_holder","holder":"abcdefgh"}` |
| `urd` | `{"id":3,"type":"stopping"}` |
| client | `{"id":4,"type":"subscribe","holder":"abcdefgh","offset":3}` |
| `urd`, each chunk | `{"id":4,"type":"output","offset":3,"data":"ayAxCv8="}` |
| `urd`, refusing a request | `{"id":4,"type":"error","message":"<text>"}` |

A holder entry is one of:

```json
{"id":"abcdefgh","pid":123,"child":124,"build":"dev","stored":26,"status":"running"}
{"id":"abcdefgh","pid":123,"child":124,"build":"dev","stored":26,"status":"exited","exit":{"code":3,"end":26}}
{"id":"abcdefgh","pid":123,"child":124,"build":"dev","stored":26,"status":"exited","exit":{"signal":15,"end":26}}
{"id":"abcdefgh","pid":123,"child":124,"build":"dev","stored":26,"status":"lost"}
```

The hello and its reply keep their shape in every protocol version. Readers
ignore additional fields. `urd` refuses a malformed hello or a different
protocol version. Each response carries the `id` the client chose for its
request. After the handshake, a malformed request ends the connection. An
`error` response to a valid request leaves the connection open.

Milestone 1 requests:

- list clients: name, build identifier, and PID for each connection that has
  completed the handshake, including the one making the request
- watch holders: all stored holders in start order, then the latest entry for
  each addition or status change. An advance of `stored` alone sends no entry.
- start a holder running `ur-ticker` with given arguments. `started` means the
  directory is published and its row stored.
- stop a running holder. `stopping` means the command was sent. The watch
  reports the exit. Unknown or ended holders get `error`.
- subscribe to a holder's output from an offset: stored output from that
  offset, then new output as `urd` stores it, in contiguous chunks of at most
  64 KiB that each carry their starting offset. The final watch entry's
  `stored` marks the end. An unknown holder or an offset past `stored` gets
  `error`.

**Build identifier.** `make install` (or `make bundle` alone) computes one
identifier per invocation from the commit, whether the tree had uncommitted
changes, and the time. It passes that identifier to the release build in
`UR_BUILD_ID`, which every binary's build script tracks. Every executable in
one build embeds the same identifier. A restart reports the same one, and the
next `make install` produces a new one even when no source changed. Other builds,
including `make lint` and `make test`, report `dev`. `ur-ticker --version`
prints `ur-ticker <identifier>` and exits without starting a stream.

**Bundle.** `Ur.app` contains `ur` as its main executable, with `urd`,
`ur-hold`, and `ur-ticker` beside it in `Contents/MacOS`. The launch agent plist
lives in `Contents/Library/LaunchAgents`, names `urd` with `BundleProgram`, and
sets `RunAtLoad` and `KeepAlive`.

**Registration.** `urd` is registered with `SMAppService`. On launch from an app
bundle, the client registers a missing agent and shows how to approve it in
System Settings when it requires approval. An unbundled client only connects:
run `target/debug/urd` and `target/debug/ur` with the same `UR_STATE_DIR` and
`UR_DATA_DIR` to use the build directory without changing Login Items.
An install changes `urd`'s
executable, so every install registers it again: it unregisters the agent,
waits for the completion handler, which runs after the old `urd` has been
killed, and registers it, retrying for up to five seconds.

**Signing.** Each helper executable is signed first, then the bundle, with the
author's Apple Development identity from the login keychain. That identity
carries a team identifier, so the bundle's designated requirement and launchd's
launch constraint for the agent stay the same across rebuilds. The certificate
is renewed yearly.

**Install.** `make install` builds the workspace in release mode with a new
build identifier, assembles and signs `Ur.app` in the build directory, and
runs that bundle's `ur` in install mode, which:

1. Copies the bundle to a staging path in `~/Applications` and moves it to
   `~/Applications/Ur.app`: a rename when nothing is installed, and an
   exchange with `renamex_np` and `RENAME_SWAP` otherwise. Every installed file
   is a new file. Running holders keep executing their original `ur-hold`, and
   new holders start the new one.
2. Runs the installed `ur` to register `urd` again, then waits up to ten seconds
   for `urd` to answer a handshake with the new build identifier, and fails with
   the registration status if it does not.
3. Sends `SIGTERM` to the running client, found by bundle identifier, waits for
   it to exit, and opens the installed bundle.
4. Removes the previous bundle.

Task 1 proved this sequence with stand-ins. Task 6 checks it with real holders.

`make uninstall` quits the client, unregisters `urd`, and removes the bundle,
leaving the state and data directories.

On macOS 27.2.1, the first install showed one **App Background Activity**
notification:

> “Ur” can run in the background. You can manage background activity in Login
> Items & Extensions.

The same banner stayed visible through an uninstall, a fresh install, and three
consecutive upgrades. No additional banner or approval prompt appeared during
those installs.

**Linux.** `urd`, `ur-hold`, and the holder format use facilities that macOS and
Linux share: `flock`, Unix sockets, and `setsid`. Service registration and
installation live in small per-platform modules. Linux support is built in a
later milestone.

### Tasks

Each task is one plan, work, and review cycle. They run in order; each builds
on the one before it. A task is done when its gate passes. Tests that need the
installed stack, the login keychain, or a GUI session run on the author's Mac;
the rest run headless.

#### 1. Install spike

Prove the install sequence with stub programs before any holder code exists.
The stub `urd` takes the daemon lock, serves a handshake with its build
identifier, and starts a stand-in holder: a `setsid` process that appends a
numbered line to a file every 100 ms. The stub `ur` performs registration and
install mode as described above. The task creates the signing setup, the launch
agent plist, the install mode, and `make install` and `make uninstall`. It runs
with the author present, since it registers a real login item.

`make test-spike` ran the first four gate checks against the real installation.
It uninstalled an existing copy first and left the last build installed for
the Login Items and logout checks. Task 6 retired that target, both stand-ins
and their `spike` directory.

Gate, on the author's Mac:

- `make install` with nothing installed and nothing registered leaves `urd`
  running from `~/Applications/Ur.app` and answering with the new build
  identifier
- three consecutive `make install` runs with no source change each produce a
  new build identifier and a new `urd` PID, and the stand-in holder keeps the
  same PID and numbers its lines consecutively throughout
- a stand-in started without `setsid` dies during an install, which shows the
  check detects disruption
- `urd` killed with `SIGKILL` is started again by launchd without help
- Login Items in System Settings shows one `Ur` entry, enabled
- after logging out and back in, `urd` is running
- `make uninstall` leaves no `Ur` login item and no `urd` process
- the notifications and prompts each install produces are recorded in this
  roadmap

#### 2. Holder

Build the `ur-hold` crate: the holder binary, `ur-ticker`, and the library
`urd` uses to start a holder, open an existing one, write input, follow output
from an offset, read status and the exit record, remove closed segments, close
the child's input, and stop the child.

Gate: `make lint` and `make test` pass, and tests show that:

- the holder runs in its own session and process group, different from those
  of the process that started it, and its child keeps running after that
  process exits
- an opener sees no holder until its directory is published, and can use it at
  once after publication
- output reads back identically from any offset, across segment boundaries
- a follower that attaches mid-segment and has read all the output is woken by
  a single write with no later write, and by output that starts a new segment
- a follower waiting on a silent holder performs no reads
- input written to `in` reaches the child, and closing input gives it end of
  file
- stop ends the child, and the exit record follows its last output
- the exit record's end offset equals the bytes of output, including when the
  child writes just before exiting
- a holder killed with `SIGKILL` is reported as lost while its child still runs
- a holder that exits normally is reported as exited, not lost
- removing closed segments leaves later offsets readable, and the current
  segment is never removed
- the hand-written format fixture reads as an exited holder with its output

#### 3. Protocol and daemon core

Create `ur-protocol` and `urd`'s core: the paths, the daemon lock, the socket
bound by rename, the handshake, the client list, and shutdown on `SIGTERM` and
`SIGINT`.

Gate: integration tests that run `urd` in temporary directories show that:

- a client connects and receives the protocol version, build identifier, and a
  PID equal to the launched process's
- a client with a different protocol version receives an error and is
  disconnected
- the client list shows each connected client's name, build identifier, and PID
- a second `urd` blocks on the daemon lock while the first runs, the first
  answers requests meanwhile, and the second takes over when the first exits
- a second `urd` exits with an error when the lock stays held for its whole
  wait, and not before
- `urd` starts and serves when a socket file from a killed `urd` remains
- `urd` exits with status 0 on `SIGTERM` and on `SIGINT`

#### 4. Holder management

`urd` starts and stops holders on request, adopts every holder directory on
startup, drains output into SQLite, removes stored segments, stores exit
records, and serves the watch and subscribe requests.

Gate: an integration test starts three `ur-ticker` holders through `urd` with a
small segment size, then restarts `urd` twenty times while they print: half with
`SIGTERM`, half with `SIGKILL` at random points. Meanwhile it stops one holder
through `urd` while `urd` is up, has one child exit on command while `urd` is
down, and writes a unique line to a survivor's `in` while `urd` is down. Reading
SQLite directly, it shows that:

- the surviving holders have the same holder and child PIDs throughout, and
  each restart produced a new `urd` PID
- each holder's stored lines are numbered consecutively from the first, with
  no gaps or duplicates, and each survivor's lines advance after the last
  restart
- the line written during the outage is stored exactly once
- the stopped holder's child and holder have exited, with its exit record and
  final output stored
- the child that exited while `urd` was down has its exit record and all of its
  output stored, through its final line
- only segments past the stored offset remain, and exited holders' directories
  are gone
- a subscriber over the socket receives each holder's output from a chosen
  offset across a restart, contiguous and without duplicates
- a holder started after the last restart reports the current build identifier

The same test against a build of `urd` that skips adoption fails
(`make test-skip-adoption`).

#### 5. Client

The `ur` client: one window showing `urd`'s build identifier and its own, and
the holders, each with its status and a live tail of its output, a control to
start a holder, and a control to stop one. The client reconnects whenever its
connection drops, retrying until `urd` answers, and resumes each tail from the
byte after the last complete line it showed. The preview keeps five LF-terminated
lines. An unfinished suffix is discarded on disconnect and read again on replay.

`make test-client-window` runs the native check with debug binaries and private
roots on a macOS desktop. Inspect the screenshots at the paths it prints.

Gate:

- GPUI headless tests against a real `urd` in temporary directories show the
  holder list and tails updating, the start and stop controls changing the
  holders `urd` reports, and the client reconnecting after `urd` is stopped,
  held down until a connection attempt fails, and started again, with each
  tail resuming without gaps or repeated lines
- in the real window on macOS, with `urd` run from the build directory,
  restarting `urd` shows the client reconnect and the tails continue

#### 6. Bundle and install

`make test-upgrade` uninstalls the existing app, runs `make install`, starts
three holders, then runs `make install` three more times without editing source.
After each replacement it sends each ticker a new line and checks the stored
history through the tick after its echo. It starts and stops a new holder to
check the installed helper too. Finally it kills `urd` with `SIGKILL` and checks
that launchd starts it again with the same holders.

Run this and `make test-skip-setsid` separately on the macOS desktop with the
login keychain available and no user holders. They replace the real app and
login agent, using private state and data roots in the signed test bundles.
Each restores a normal build afterward, even on test failure. If interrupted,
run the printed recovery command, which also ends the test's holders.

Gate: on the author's Mac, `make test-upgrade` passes for a first install and
for three consecutive installs with no source change, and shows that:

- the holders have the same holder and child PIDs before and after each install
- `urd` has a new PID and reports the new build identifier
- each holder's stored lines are consecutive across the installs and advance
  after the new `urd`'s handshake
- the client list shows one `ur` client, with a new PID and the new build
  identifier
- a holder started after the install reports the new build identifier

`UR_SEED_RUSTFLAGS='--cfg ur_skip_setsid' make test-upgrade` must fail:
launchd ends the holders and their children with the first daemon.
`make test-skip-setsid` passes only when it observes that loss after a
successful first replacement and restores the ordinary installation.

### Milestone gate

On the author's Mac, with three holders running, `make install` from a clean
checkout passes `make test-upgrade`, and the client window shows the new build
identifiers with the same holders and their tails continuing.
