# Holder management (Milestone 1, task 4)

## Goal

`docs/roadmap.md` task 4: `urd` manages holders. When the work is done:

- `urd` starts a holder running `ur-ticker` and stops a holder when a client asks.
- On startup `urd` adopts every holder directory: it resumes each holder from its stored offset,
  stores the output and exit record of holders that ended while it was down, and removes the
  directories it no longer needs.
- `urd` drains each holder's output into SQLite, removes the segments it has stored, and stores exit
  records, as the roadmap's **Draining output** decision defines it.
- `urd` serves the watch and subscribe requests of the **Protocol** decision.
- An integration test shows every item of task 4's gate (`docs/roadmap.md:377`), and the same test
  hangs against a `urd` built to skip adoption.
- `make lint` still lints `urd` built for Linux.

The client does not use these requests yet. Task 5 does that.

## Related code

- `docs/roadmap.md:162` — **Draining output**: follow each holder from `ctl`, store output with the
  offset stored through in one transaction, remove closed segments, store the exit record, remove
  the directory, and resume from the stored offset on startup.
- `docs/roadmap.md:143`, `:150`, `:154` — **Holder start**, **Holder status**, and the format as a
  compatibility contract.
- `docs/roadmap.md:177` — **Stopping `urd`**: finish pending database writes and exit 0 within five
  seconds; holders keep running.
- `docs/roadmap.md:189`, `:206` — **Protocol** and the milestone's requests. Task 3 implemented the
  handshake and the client list.
- `docs/roadmap.md:86` — test-only behavior is selected with a custom `--cfg` flag.
- `docs/roadmap.md:371` — task 4 and its gate.
- `crates/ur-hold/src/start.rs:82` — `Starter::start`, which returns once the holder is published.
  `crates/ur-hold/src/holder.rs:40`, `:89`, `:110`, `:118`, `:141` — `Holder::open`, `status`,
  `follow`, `remove_closed_segments`, and `stop`. `crates/ur-hold/src/follow.rs:85` — a `Follower`
  reaches end of file only after the holder has released its lock, with the exit record's end
  offset as its end, or the last segment's end for a lost holder.
- `crates/ur-hold/src/serve.rs:90` — the holder's own start, where it will close inherited
  descriptors.
- `crates/ur-hold/tests/fixtures/v1/fixture2` — the format 1 fixture: an exited holder with PID
  4242, child 4243, build `fixture`, exit code 3, and 26 bytes of output in `out-0` and `out-14`.
- `crates/ur-protocol/src/message.rs:64`, `:82` — `RequestBody` and `ResponseBody`, each with one
  variant. `crates/ur-protocol/src/lib.rs:12` and `crates/urd/tests/daemon.rs:116` destructure
  `ResponseBody` with an irrefutable pattern, which stops compiling when variants are added.
- `crates/urd/src/main.rs:91` — `serve`: lock, signals, stand-ins, bind, threads, wait for a signal.
  `crates/urd/src/main.rs:35` — the argument match, which takes `--lock-wait` alone.
- `crates/urd/src/server.rs:29`, `:105` — `serve` and `handle`: one thread per connection, which
  reads requests and writes responses on the same thread.
- `crates/urd/tests/daemon.rs:22`, `:33`, `:46` — `until`, `roots`, and `Daemon`, the helpers the
  new tests share. `:218` asserts the log has exactly two lines, so `urd` adds no routine log line.
- `crates/ur-hold/tests/holder.rs:49`, `:65` — the `Kill` guard and the pattern of killing a
  holder and its child when a test ends.
- `scripts/test-load.sh` — runs every test executable four times per core at once. The new tests
  run under it.
- `Cargo.toml:27` — the workspace lints. `Makefile:14` — `lint`. `crates/urd/Cargo.toml:14` —
  `mimalloc` as a macOS-only dependency, because the Linux lint cannot compile C.
- `.agents/reviews/roadmap-pressure-test.md` findings 8, 13, 15, 17, 18, 20 and
  `.agents/reviews/roadmap-pressure-test-astra.md` findings 4, 6, 7, 9, 10, 12 — the findings on
  draining, adoption, subscribe, and the restart gate. The roadmap's decisions answer them; the
  tests below cover the ones that are `urd` behavior.

Checked on this Mac in a scratch copy of the workspace:

- `rusqlite` 0.44.0 with `bundled` builds for macOS. `cargo clippy -p urd --target
  x86_64-unknown-linux-gnu` fails with it (`failed to find tool "x86_64-linux-gnu-gcc"`) and passes
  when `bundled` is a macOS-only feature. Without default features `rusqlite` adds `rusqlite`,
  `libsqlite3-sys`, `bitflags`, `smallvec`, `fallible-iterator`, and `fallible-streaming-iterator`.
- The types under Decisions serialize to exactly the lines in the wire table and parse back.
- The schema under Decisions is accepted by the bundled SQLite 3.55.0. `u64` is not a `rusqlite`
  parameter type. The `append` update changes no row when the offset is not the stored offset. A
  second connection reads while the first holds the database open. After the last connection closes,
  `ur.db-wal` is gone.
- Reading `/dev/fd` lists the process's open descriptors, including ones inherited from the shell.
- `RUSTFLAGS='--cfg ur_skip_adoption' cargo build -p urd -p ur-hold --target-dir
  target/skip-adoption` builds a `urd` where `cfg!(ur_skip_adoption)` is true with `ur-hold` beside
  it. With `unexpected_cfgs` configured as below, Clippy does not warn about the flag.
- `cargo build -p urd` does not build `target/debug/ur-hold`.

Not checked: no part of `urd`'s holder management was prototyped, and the restart test was not run,
so its duration under `make test-load` is unknown.

## Decisions

### Wire format

Protocol version 1 gains four requests. `PROTOCOL` stays 1: no build with the handshake alone has
shipped a client that sends requests.

| Direction | Line |
| --- | --- |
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

- **Watch.** `holders` lists every holder `urd` has stored, in the order they were started. A
  `holder` line follows when a holder is added and when its status changes. An advance of the stored
  offset alone sends nothing: subscribers see it in their chunks, and `stored` in an entry is the
  value when the entry was sent. A watcher that falls behind gets each changed holder's latest entry
  once. Milestone 1 has no request that removes a holder, so entries are never removed.
- **Start.** `args` are `ur-ticker`'s arguments. `started` carries the new entry. It arrives once the
  holder is published and its row is stored. A start that fails answers `error`.
- **Stop.** `stopping` arrives once `urd` has sent the holder its `stop` command. The exit arrives
  on the watch. A holder that is not running, or an unknown ID, answers `error`.
- **Subscribe.** `urd` sends the stored output from `offset`, then each chunk as it stores it. Each
  chunk starts where the one before it ended, and the first starts at `offset`. `data` is standard
  base64 with padding. A chunk is at most 64 KiB of output, so its line is under the 1 MiB limit.
  After the last chunk of a holder that has ended `urd` sends nothing more for the request; the
  watch entry's `stored` is the final offset. An unknown ID, or an `offset` past the stored offset,
  answers `error`.
- **An `error` response leaves the connection open.** A line that is not a request still ends it.

### `ur-protocol`

- **`base64` 0.23.1** (`default-features = false`, feature `alloc`) encodes `data`. It has no
  dependencies. `Output`'s field is `Vec<u8>` with a private `serde` `with` module.
- **`ChildExit` and `ExitRecord` have the names `ur-hold` gives the same things.** `ur-protocol`
  does not depend on `ur-hold`, so the client does not link the holder library; `urd` converts.
- **A holder's status carries its exit record**, so an exited entry without one cannot be built.

### `ur-hold`

- **The holder closes every descriptor above 2 when it starts.** On macOS, `accept` and `connect`
  set close-on-exec in a second call, so a holder started on one `urd` thread can inherit a client
  connection another thread is accepting. That client would then see no end of file when `urd`
  exits, for as long as the holder or its child runs. The holder lists `/dev/fd` and closes what it
  finds before it creates anything.
- **`ur_hold::list`** reports what the `holders` directory contains: published IDs, and the IDs of
  `.start-` directories. **`ur_hold::wait_for_start`** resolves one `.start-` directory: it returns
  the holder once the directory is published, and removes the directory and returns `None` when its
  lock is free or missing. It checks every 10 ms. A start takes a few milliseconds, and the new
  `urd` has no readiness pipe to wait on, so nothing shorter than a check exists.
- **`Holder::remove`** removes the holder's directory. The directory layout stays in `ur-hold`.

### `urd`: database

- **`rusqlite` 0.44.0**, without default features. The `bundled` feature is enabled for macOS only,
  for the reason `mimalloc` is: the Linux lint on this Mac has no C compiler. A Linux build links
  the system SQLite until the Linux milestone decides otherwise.
- **Write-ahead logging, default synchronous mode.** A test, and later a tool, can read `ur.db`
  while `urd` writes it.
- **Schema, version 1 in `PRAGMA user_version`:**

```sql
CREATE TABLE holders (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    pid INTEGER NOT NULL,
    child INTEGER NOT NULL,
    build TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('running', 'exited', 'lost')),
    stored INTEGER NOT NULL DEFAULT 0,
    exit_code INTEGER,
    exit_signal INTEGER,
    CHECK ((status = 'exited') = (exit_code IS NOT NULL OR exit_signal IS NOT NULL)),
    CHECK (exit_code IS NULL OR exit_signal IS NULL)
) STRICT;
CREATE TABLE output (
    holder TEXT NOT NULL REFERENCES holders (id),
    offset INTEGER NOT NULL,
    bytes BLOB NOT NULL,
    PRIMARY KEY (holder, offset)
) STRICT, WITHOUT ROWID;
```

  `seq` is the start order. `stored` is the stored offset: the number of the holder's output bytes
  in `output`. An exited holder's exit record is its `exit_code` or `exit_signal` with `stored` as
  the end offset. `output.offset` is the offset of the chunk's first byte.
- **`urd` opens a database of version 0 by creating the schema, and refuses any version but 0 and
  1** with `ur.db has version <n>, which this urd does not know`, exiting with status 1.
- **A chunk is stored only at the stored offset.** `append` inserts the chunk and runs
  `UPDATE holders SET stored = <offset + length> WHERE id = <id> AND stored = <offset>` in one
  transaction, and fails without committing when that update changes no row. Stored output therefore
  has no gap and no repeat whatever the caller does.
- **The exit record is stored in its own transaction after the last output**, with
  `WHERE stored = <end>`, so it is never stored before all the output. This differs from the
  roadmap's wording, which stores both in one transaction; `Follower` gives the last chunk before it
  reports the end. A `urd` killed between the two finds the holder's directory on the next start
  with nothing left to read and stores the record then.
- **The data directory gets the state directory's treatment**: created with mode `0700`, and set to
  it on every start. It holds every agent's output.

### `urd`: holders

- **One `Holders` value owns holder management.** It holds the `Store`, the list of entries behind
  one `Mutex`, and one `Condvar` that every change notifies. `server.rs` calls it; nothing else
  touches the database or a holder directory. No code holds the store's lock and the list's lock at
  once.
- **One drain thread per running holder.** It removes the closed segments the stored offset
  already covers, follows the holder from its stored offset, and for each read: `Store::append`,
  then the entry's `stored` and `notify_all`, then `remove_closed_segments`. At end of file it reads
  `Holder::status`, stores `exited` with the record or `lost`, removes the directory, and updates
  the entry.
- **Adoption, before the socket is bound**, so the first watch lists every holder:
  1. Load the rows as entries.
  2. For each published ID from `ur_hold::list`, in ID order, open the holder and `track` it: if
     its row has ended, remove the directory; otherwise insert a row when there is none, keep the
     `Holder` in the entry, and start its drain thread.
  3. Store `lost` for each row that is `running` and has no directory.
  4. For each `.start-` ID, start a thread that calls `wait_for_start` and tracks the holder it
     returns. This is a start that was in progress when the last `urd` died.
- **A directory `urd` cannot open is logged and left alone**: `holder <name>: <error>`. That covers
  a holder of a format version this `urd` does not know.
- **A drain that fails is logged the same way and stops.** The entry keeps its last status and the
  directory stays, and the next `urd` start tries again.
- **`urd` never signals a holder or child by PID.** The child of a lost holder is left as it is.
- **Start** runs `Starter::start` on the connection's thread with `ur-hold` and `ur-ticker` from the
  directory of `urd`'s own executable, resolved once at startup, then tracks the holder. A `urd`
  killed after publication and before the row is stored leaves a directory with no row, which
  adoption handles.
- **`urd --segment-size <bytes>`** sets the segment size of the holders it starts, for tests.
- **Subscribers read from SQLite.** A subscription is a thread that waits on the `Condvar` until the
  entry's `stored` passes its position or the holder has ended, reads the chunk at its position from
  the store, and writes it. Stored and new output take the same path, so no handoff between them
  exists, a slow client holds up only its own thread, and `urd` buffers nothing for it.
- **Each watch is a thread** that waits on the `Condvar` for an entry changed since the last one it
  sent.
- **A connection's threads share its stream behind a `Mutex`**, locked for one line at a time. When
  the connection's reader reaches end of file or an error, it marks the connection closed, shuts
  the stream down, and notifies the `Condvar`, and the watch and subscription threads end. A thread
  whose write fails shuts the stream down, which ends the reader.
- **Stopping.** On the signal, `urd` logs `stopping on signal <n>`, then `Store::close` takes the
  store's lock, which waits for a transaction in progress, closes the connection, and keeps the
  lock until the process exits, so no later write starts. Closing the last connection removes
  `ur.db-wal`.

### Test-only build

- **`--cfg ur_skip_adoption`** builds a `urd` that loads the rows and skips the rest of adoption.
  The code is `if cfg!(ur_skip_adoption) { return Ok(()); }`, so both paths are always compiled and
  linted. `unexpected_cfgs` declares the flag in the workspace lints.
- **`make test-skip-adoption`** builds that `urd` and `ur-hold` into `target/skip-adoption` and runs
  `restarts_hang_without_adoption`, an ignored test that runs the gate's scenario against it and
  passes only when the scenario's wait for stored output after a restart hangs. It is a separate
  target because it builds the workspace's dependencies a second time and waits out a 10 s deadline.

## Check your assumptions

None.

## Test plan

No existing test starts a holder through `urd` or reads `ur.db`, so the gate needs new tests. They
go in `crates/urd/tests/holders.rs`. `daemon.rs`'s helpers move to `crates/urd/tests/common/mod.rs`
for both files.

Every test that starts a holder holds a guard that, when dropped, reads `pid` and `child` in each
directory under `<state>/holders` and sends both `SIGKILL`, after the `Daemon` guard. Tests read
SQLite with `rusqlite::Connection::open(paths.database())`, opened for one check and closed. Test
clients use a raw `UnixStream` with `HANG` as its read timeout and `read_message`/`write_message`,
as `daemon.rs`'s `raw` does, so a missing response fails as a hang.

### The gate scenario

`scenario(urd: &Path, hang: Duration)` in `holders.rs`:

1. Start `urd --segment-size 64`. On a control connection send `watch_holders` and expect an empty
   `holders`. Start holders A, B, and C with `["--interval", "10"]`, and keep each `started` entry.
   On a subscriber connection subscribe to each from offset 3.
2. Shuffle ten `SIGTERM` and ten `SIGKILL` restarts with a seed read from `/dev/urandom` and
   printed. For each:
   - `SIGTERM`: wait for the running `urd` to serve. Wait, reading SQLite, until each running
     holder's `stored` passes its value from before this `urd` was started; the failure says
     `test hung: holder <id> stored nothing after urd <pid> started`. Check that a new `holders`
     list has each running holder's `pid` and `child` as started and that each of those processes
     answers signal 0. Read the subscriber up to each holder's `stored`. Send `SIGTERM`, expect
     status 0, and expect no `ur.db-wal`.
   - `SIGKILL`: either a random 0–200 ms after the process was spawned, or a random 0–50 ms after
     it began serving, chosen at random. Reap it.
   - Start the next `urd` and check its PID differs from the last one's.
3. Three actions, each in a different restart:
   - In the fourth `SIGTERM` restart, before the signal: `stop_holder` A, expect `stopping`, and
     wait for A's `exited` entry on the watch.
   - After the sixth restart's `urd` is reaped and before the next starts: write `exit 7\n` to
     B's `in` with `ur_hold::Holder::input`, and wait until `Holder::status` is `Exited`.
   - After the twelfth restart's `urd` is reaped: write `marker-<seed>\n` to C's `in`, and follow
     C's directory from the stored offset until `echo marker-<seed>\n` appears.
4. After the last restart: wait for `urd` to serve and for C's `stored` to advance. Start holder D
   and compare its entry's `build` with the welcome's `build`, with `holders/<D>/build`, and with
   its row.
5. Read SQLite in one transaction and check each holder.

The subscriber reconnects and subscribes again from each holder's next offset when its connection
ends. It checks each chunk starts where the last ended as it reads.

| Gate item (`docs/roadmap.md:377`) | Assertion |
| --- | --- |
| same holder and child PIDs throughout; a new `urd` PID each restart | step 2's list and signal checks; each `urd`'s PID against the last, and the welcome's against the spawned process |
| lines numbered consecutively from the first, no gaps or duplicates; survivors advance after the last restart | step 5: each holder's chunks ordered by `offset` start at 0, each starts at the last one's end, and their length is `stored`; their `tick <n>` lines count from 1 by 1, ignoring a last line with no line feed; step 4's wait |
| the outage line is stored exactly once | step 5: C's output has `echo marker-<seed>\n` once |
| the stopped holder's child and holder have exited, with exit record and final output | A's row is `exited` with `exit_signal` 15, its output ends with a whole tick line, and both PIDs answer `ESRCH` |
| the child that exited while `urd` was down has its exit record and all output | B's row is `exited` with `exit_code` 7 and its output ends with `echo exit 7\n` |
| only segments past the stored offset remain; exited holders' directories are gone | for C and D, until true: read `stored`, then list the directory's segments in order, and every segment after the first starts past `stored`; A's and B's directories do not exist |
| a subscriber receives each holder's output from a chosen offset across a restart | the subscriber's bytes for each holder equal the stored bytes from offset 3 through its position, it received a chunk before the first restart and after the last, and A's and B's positions reach their `stored` |
| a holder started after the last restart reports the current build identifier | step 4 |
| the same test against a `urd` that skips adoption fails | `restarts_hang_without_adoption` |

- `holders_survive_twenty_restarts` runs `scenario(env!("CARGO_BIN_EXE_urd"), HANG)`.
- `restarts_hang_without_adoption` is `#[ignore]`d with the reason
  `needs make test-skip-adoption`. It runs `scenario` with the path in `UR_SKIP_ADOPTION_URD` and a
  10 s `hang` under `std::panic::catch_unwind`, and passes when the panic message starts with
  `test hung: holder` and ends with `started`. In a dev build both `build` values are `dev`, so
  step 4 shows the entry carries the holder's `build` file; the fixture test below shows it is not
  `urd`'s own.

### Other new tests in `holders.rs`

Each guards a decision the gate scenario does not reach.

- `fixture_holder_is_adopted_as_exited`: before `urd` starts, the test copies the fixture to
  `holders/fixture2`, copies it again to `holders/fixture3` with `version` `2\n`, and makes
  `holders/.start-abcdefgh` holding an empty `lock`. The watch lists one entry: `fixture2`, PID
  4242, child 4243, build `fixture`, `exited` with code 3 and end 26. Its stored output is
  `tick 1\ntick 2\necho exit 3\n`. `holders/fixture2` and `holders/.start-abcdefgh` go away,
  `holders/fixture3` stays with its files, and `urd.log` names `fixture3`. Guards adoption of a
  holder with no row, the format fixture through `urd`, the unknown-version rule, and the removal of
  a failed start.
- `holder_published_after_urd_starts_is_adopted`: the test copies the fixture to
  `holders/.start-fixture2` and takes an exclusive `flock` on its `lock`. `urd` serves an empty
  list and the directory stays. The test renames it to `holders/fixture2`: the watch sends a
  `running` entry. The test releases the lock: the watch sends the `exited` entry. Guards the start
  in progress when `urd` starts.
- `killed_holder_is_stored_as_lost`: start a holder with `["--interval", "3600000"]`, subscribe from
  0 and read `tick 1\n`, then `SIGKILL` the holder's PID. The watch sends `lost` with `stored` 7,
  the row is `lost` with no exit columns, and the directory goes away. The test does not check the
  child: `ur-ticker` exits when its holder's pipes close.
- `requests_for_a_missing_holder_get_an_error`: `stop_holder` and `subscribe` for `aaaaaaaa`, a
  `subscribe` to a running holder at an offset past its `stored`, and a `stop_holder` for a holder
  that has exited each answer `error` with the request's `id`; `list_clients` on the same connection
  still answers.

### Unit tests

- `messages_have_their_wire_form` (`ur-protocol`, existing): add each line of the wire table and
  the four entries, serialized exactly and parsed back.
- `store.rs`, each on a database in a `/tmp` directory; the integration tests cannot make `urd`
  misuse its own store:
  - `append_stores_only_at_the_stored_offset`: appends at 0 and 7 succeed; an append at 20 and a
    second at 7 fail and leave `stored` and the rows as they were.
  - `read_returns_stored_bytes_from_any_offset`: with chunks at 0 and 7, each offset 0–13 returns
    the bytes from there to its chunk's end, and 14 returns `None`.
  - `finish_needs_the_exit_record_to_end_at_the_stored_offset`: `exited` with another `end` fails
    and the row stays `running`; with `stored` it succeeds and `holders()` returns the record.
  - `open_refuses_an_unknown_version`: a database with `user_version` 2 fails to open and its
    version is still 2.
- `holder_closes_descriptors_its_starter_leaked` (`crates/ur-hold/tests/holder.rs`): the test clears
  close-on-exec on a pipe's write end, numbered `n`, and starts a holder running
  `if [ -e /dev/fd/$1 ]; then echo leaked; else echo closed; fi` with `n`. Its output is
  `closed\n`. No existing test starts a holder from a process with an inheritable descriptor.

## Implementation plan

Each task ends with `make lint` and `make test` passing. `make` passes `--locked`, so after a change
to a `Cargo.toml` run `cargo build --workspace` once without it. Before the work is done run
`make test-load` and `make test-skip-adoption`, and show each gate item's assertion failing with its
behavior removed.

### 1. `ur-protocol`

Files: `Cargo.toml`, `crates/ur-protocol/Cargo.toml`, `crates/ur-protocol/src/message.rs`,
`crates/ur-protocol/src/lib.rs`

- `Cargo.toml`, `[workspace.dependencies]`:

```toml
base64 = { version = "0.23.1", default-features = false }
rusqlite = { version = "0.44.0", default-features = false }
ur-hold = { path = "crates/ur-hold", version = "0.1.0", default-features = false }
```

- `Cargo.toml`, `[workspace.lints.rust]`:

```toml
unexpected_cfgs = { level = "warn", check-cfg = ['cfg(ur_skip_adoption)'] }
```

- `crates/ur-protocol/Cargo.toml`: `base64 = { workspace = true, features = ["alloc"] }`.
- `message.rs`:

```rust
/// How a held child ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChildExit { Code(i32), Signal(i32) }

/// What a holder recorded when its child exited and its output ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExitRecord { #[serde(flatten)] pub exit: ChildExit, pub end: u64 }

/// Whether a holder is running, and how it ended if it is not.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum HolderStatus { Running, Exited { exit: ExitRecord }, Lost }

/// One holder, as `urd` has stored it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HolderInfo {
    pub id: String,
    pub pid: u32,
    pub child: u32,
    pub build: String,
    pub stored: u64,
    #[serde(flatten)]
    pub status: HolderStatus,
}

pub enum RequestBody {
    ListClients,
    WatchHolders,
    StartHolder { args: Vec<String> },
    StopHolder { holder: String },
    Subscribe { holder: String, offset: u64 },
}

pub enum ResponseBody {
    Clients { clients: Vec<ClientInfo> },
    Holders { holders: Vec<HolderInfo> },
    Holder { holder: HolderInfo },
    Started { holder: HolderInfo },
    Stopping,
    Output { offset: u64, #[serde(with = "base64_bytes")] data: Vec<u8> },
    Error { message: String },
}
```

- `base64_bytes` is a private module in `message.rs` with `serialize` and `deserialize` over
  `base64::engine::general_purpose::STANDARD`.
- `lib.rs`: export `ChildExit`, `ExitRecord`, `HolderInfo`, and `HolderStatus`; the example matches
  `ResponseBody::Clients` with `if let`; the crate documentation names the holder requests.
- Extend `messages_have_their_wire_form`.

### 2. `ur-hold`

Files: `crates/ur-hold/src/serve.rs`, `crates/ur-hold/src/holder.rs`, `crates/ur-hold/src/list.rs`,
`crates/ur-hold/src/lib.rs`, `crates/ur-hold/tests/holder.rs`

- `serve.rs`: `close_inherited() -> io::Result<()>` collects the numbers above 2 that `/dev/fd`
  lists, then calls `libc::close` on each, ignoring the result: the list includes the descriptor
  that read the directory, which is closed by then. `start` calls it first, before `setsid`.
- `holder.rs`: `Holder::remove(&self) -> io::Result<()>` is `fs::remove_dir_all` of the directory.
- `list.rs`:

```rust
/// What a `holders` directory contains.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Listing {
    /// Published holders, sorted by ID.
    pub published: Vec<Id>,
    /// Starts that have not published, sorted by ID. Each is in progress or failed.
    pub starting: Vec<Id>,
}

/// Lists `holders`. A missing directory is empty. Names that are neither an ID nor
/// `.start-<id>` are skipped.
pub fn list(holders: &Path) -> io::Result<Listing>;

/// Waits for the start of `id` to end. Returns the holder once it is published. Returns `None`
/// when the start failed, after removing its `.start-` directory.
pub fn wait_for_start(holders: &Path, id: &Id) -> io::Result<Option<Holder>>;
```

- `wait_for_start` loops: `Holder::open`, returning the holder, or the error unless it is
  `NotFound`. Then open `.start-<id>/lock`: if the `.start-` directory is missing, try
  `Holder::open` once more and return its holder or `None`; if the lock file is missing or
  `try_lock_shared` succeeds, remove the directory, ignoring `NotFound`, and return `None`.
  Otherwise sleep `START_POLL` (10 ms).
- `lib.rs`: declare `list` and export `Listing`, `list`, and `wait_for_start`.
- Write `holder_closes_descriptors_its_starter_leaked`.

### 3. `urd`: the store

Files: `crates/urd/Cargo.toml`, `crates/urd/src/store.rs`, `crates/urd/src/main.rs`

- `crates/urd/Cargo.toml`: `rusqlite.workspace = true` and `ur-hold.workspace = true` under
  `[dependencies]`; `rusqlite = { workspace = true, features = ["bundled"] }` beside `mimalloc`
  under the macOS target, and the comment there covers both.
- `store.rs`, with `mod store;` in `main.rs`:

```rust
/// The database: holders and their stored output.
pub struct Store { db: Mutex<Connection> }

impl Store {
    /// Opens `path`, creating the schema in a new database.
    pub fn open(path: &Path) -> Result<Self>;
    /// Every holder, in start order.
    pub fn holders(&self) -> Result<Vec<HolderInfo>>;
    /// Stores a running holder with nothing stored. Does nothing if its row exists.
    pub fn insert(&self, holder: &HolderInfo) -> Result<()>;
    /// Stores `bytes` at `offset`, which must be the holder's stored offset.
    pub fn append(&self, id: &str, offset: u64, bytes: &[u8]) -> Result<()>;
    /// Stores how a running holder ended. An exit record must end at the stored offset.
    pub fn finish(&self, id: &str, status: HolderStatus) -> Result<()>;
    /// The stored bytes from `offset` to the end of the chunk that holds it.
    pub fn read(&self, id: &str, offset: u64) -> Result<Option<Vec<u8>>>;
    /// Closes the database and blocks every later call until the process exits.
    pub fn close(&self);
}
```

- `open`: `PRAGMA journal_mode = WAL`; read `user_version`; for 0 run the schema and
  `PRAGMA user_version = 1` in one transaction; for any value but 0 and 1 fail with the message
  under Decisions.
- Offsets cross into SQL through `i64::try_from` and back through `u64::try_from`.
- `read`: `SELECT offset, bytes FROM output WHERE holder = ?1 AND offset <= ?2 ORDER BY offset DESC
  LIMIT 1`, then the bytes after `?2 - offset`, or `None` when that chunk ends at or before `?2`.
- `close`: the field is `Mutex<Option<Connection>>` or the equivalent; `close` takes the connection
  out, calls `Connection::close`, and forgets the guard.
- Write the four store tests.

### 4. `urd`: holders

Files: `crates/urd/src/holders.rs`, `crates/urd/src/main.rs`

- `holders.rs`, with `mod holders;` in `main.rs`: `Holders` as Decisions describes, built by
  `Holders::open(paths: &Paths, store: Store, log: Log, segment_size: Option<u64>) ->
  Result<Arc<Self>>`, which resolves `ur-hold` and `ur-ticker` beside `std::env::current_exe()`,
  loads the rows, and adopts.
- The list is `Vec<Entry>` with a `version: u64`. An `Entry` has the `HolderInfo`, the `version` at
  which it was added or its status last changed, and `Option<ur_hold::Holder>`, which is `Some`
  while its drain runs.
- `adopt` follows the four steps under Decisions and begins with the `cfg!(ur_skip_adoption)`
  return.
- `track(self: &Arc<Self>, holder: ur_hold::Holder) -> Result<HolderInfo>` is the one path by which
  a published holder enters the list, used by adoption, by `wait_for_start` threads, and by `start`.
- `drain` reads with a 64 KiB buffer. Its errors go to the log as `holder <id>: <error>`.
- `start(self: &Arc<Self>, args: &[String]) -> Result<HolderInfo>`; `stop(&self, id: &str) ->
  Result<()>`, which fails with `no holder <id>` or `holder <id> is not running`.
- `snapshot(&self) -> (Vec<HolderInfo>, u64)` returns every entry with the list's version, without
  waiting. `changes(&self, seen: u64, closed: &AtomicBool) -> Option<(Vec<HolderInfo>, u64)>` blocks
  until an entry's version passes `seen` and returns those entries with the list's version, or
  `None` once `closed` is set.
- `subscribe(&self, id: &str, offset: u64) -> Result<()>` checks the ID and the offset.
  `next_output(&self, id: &str, position: u64, closed: &AtomicBool) -> Result<Option<Vec<u8>>>`
  blocks until `stored` passes `position` and returns the chunk from the store, or `None` once the
  holder has ended with nothing past `position` or `closed` is set.
- `wake(&self)` locks the list and calls `notify_all`, for a connection that closed.
  `close(&self)` calls `Store::close`.
- `main.rs`:
  - Arguments: any of `--lock-wait <milliseconds>` and `--segment-size <bytes>`, in a loop like
    `ur-hold`'s, then nothing; `stand-in` as now. The usage line names both flags.
  - `prepare` also creates the data directory with mode `0700` and sets that mode.
  - `serve`: after `stand_in::start_all`, `Store::open(&paths.database())`, then `Holders::open`,
    then `server::bind`. The accept thread gets the `Arc<Holders>`. After the signal: log
    `stopping on signal <n>`, then `holders.close()`.

### 5. `urd`: the server

Files: `crates/urd/src/server.rs`

- `serve` takes `&Arc<Holders>` and passes it to each connection.
- `handle` keeps one `Arc` of a connection value holding the stream behind a `Mutex` and a `closed:
  AtomicBool`. Every response goes through its `send`, which locks for one `write_message`.
- The request loop:
  - `ListClients`: as now.
  - `WatchHolders`: start a thread that sends `holders` from `snapshot`, then a `holder` line for
    each entry of each `changes` since that version.
  - `StartHolder`, `StopHolder`: call `Holders` and send `started`, `stopping`, or `error` with the
    error's text through `diagnostic`.
  - `Subscribe`: call `subscribe`; on an error send `error`; otherwise start a thread that sends an
    `output` line for each `next_output`, advancing its position by the chunk's length.
- When the loop ends, by end of file or an error, set `closed`, shut the stream down in both
  directions, and call `Holders::wake`. A watch or subscription thread whose `send` fails shuts the
  stream down and returns.

### 6. Tests and the Makefile

Files: `crates/urd/tests/common/mod.rs`, `crates/urd/tests/daemon.rs`,
`crates/urd/tests/holders.rs`, `Makefile`

- `common/mod.rs`: `HANG`, `TIMER`, `until`, `roots`, `connect`, and `Daemon` from `daemon.rs`, with
  `#![allow(dead_code, reason = "each test file uses part of this module")]`. Add
  `until_within(hang, what, probe)`, which `until` calls with `HANG`; `Daemon::start_with(urd:
  &Path, paths, args)`; a check that `ur-hold` exists beside the `urd` under test, failing with
  `run cargo build --workspace first`; the holder guard; and the raw test client.
- `daemon.rs`: use `common`; `list` matches `ResponseBody::Clients` with `let ... else`.
- `holders.rs`: the scenario and the tests in the Test plan.
- `Makefile`, with the target in `.PHONY`:

```make
# The restart test must hang against a urd that skips adoption.
test-skip-adoption:
	RUSTFLAGS='--cfg ur_skip_adoption' cargo build -p urd -p ur-hold --locked --target-dir target/skip-adoption
	UR_SKIP_ADOPTION_URD=$(CURDIR)/target/skip-adoption/debug/urd cargo test -p urd --test holders --all-features --locked -- --ignored --exact restarts_hang_without_adoption
```

## Documentation updates

- `docs/roadmap.md`, **Paths**: `urd` sets the data directory's mode to `0700` on every start too.
- `docs/roadmap.md`, **Holder start**: the holder closes every descriptor above 2 before it creates
  its directory; a `urd` that starts while a start is in progress adopts the holder once it is
  published.
- `docs/roadmap.md`, **Draining output**: the exit record is stored in its own transaction after the
  last output, checked against the stored offset; a directory `urd` cannot open is logged and left;
  a row that is running with no directory is stored as lost.
- `docs/roadmap.md`, **Protocol**: the wire table's lines and the four holder entries; the watch
  sends an entry when a holder is added or its status changes; `stopping` and `error`; an `error`
  response leaves the connection open.
- `docs/roadmap.md`, **Repository**: `make test-skip-adoption`.
- `docs/roadmap.md`, task 4's gate: its last sentence names `make test-skip-adoption`.
- `AGENTS.md`, **Checks**: `make test-skip-adoption`, and that it passes before a change to `urd`'s
  adoption or to `crates/urd/tests/holders.rs` is done.
