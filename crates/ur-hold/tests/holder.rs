//! Exercise the published format and both binaries, independently of `urd`.

use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant};

use rustix::io::{Errno, FdFlags, fcntl_dupfd_cloexec, fcntl_setfd};
use rustix::process::{
    Pid, Signal, getpgid, getsid, kill_process, kill_process_group, test_kill_process,
};
use tempfile::TempDir;
use ur_hold::{ChildExit, ExitRecord, Holder, Starter, Status};

const HOLD: &str = env!("CARGO_BIN_EXE_ur-hold");
const TICKER: &str = env!("CARGO_BIN_EXE_ur-ticker");
const HANG: Duration = Duration::from_secs(60);
const TIMER: Duration = Duration::from_millis(200);

fn guarded<T: Send + 'static>(what: &str, run: impl FnOnce() -> T + Send + 'static) -> T {
    let (done, wait) = mpsc::channel();
    let worker = thread::spawn(move || {
        let result = run();
        let _ = done.send(());
        result
    });
    if let Err(RecvTimeoutError::Timeout) = wait.recv_timeout(HANG) {
        panic!("test hung: {what}");
    }
    worker.join().unwrap()
}

#[test]
fn ticker_version_reports_the_build_without_ticking() {
    let output = Command::new(TICKER).arg("--version").output().unwrap();
    assert!(output.status.success());
    assert_eq!(output.stdout, b"ur-ticker dev\n");
}

fn directory() -> TempDir {
    tempfile::Builder::new()
        .prefix("ur-")
        .tempdir_in("/tmp")
        .unwrap()
}

fn pid(raw: u32) -> Pid {
    Pid::from_raw(i32::try_from(raw).unwrap()).unwrap()
}

struct Kill(Pid);

impl Drop for Kill {
    fn drop(&mut self) {
        let _ = kill_process(self.0, Signal::KILL);
    }
}

struct KillGroup(Pid);

impl Drop for KillGroup {
    fn drop(&mut self) {
        let _ = kill_process_group(self.0, Signal::KILL);
    }
}

fn start(starter: &Starter) -> (Holder, [Kill; 2]) {
    let holder = starter.start().unwrap();
    let guard = [Kill(pid(holder.child())), Kill(pid(holder.pid()))];
    (holder, guard)
}

fn quiet(dir: &TempDir) -> Starter {
    Starter::new(HOLD, dir.path(), TICKER).args(["--interval", "3600000"])
}

fn shell(dir: &TempDir, script: &str) -> Starter {
    Starter::new(HOLD, dir.path(), "/bin/sh").args(["-c", script])
}

fn expect(reader: &mut impl Read, bytes: &[u8]) {
    let mut buf = vec![0; bytes.len()];
    reader.read_exact(&mut buf).unwrap();
    assert_eq!(buf, bytes);
}

fn rest(mut reader: impl Read) -> Vec<u8> {
    let mut buf = Vec::new();
    reader.read_to_end(&mut buf).unwrap();
    buf
}

fn exited(holder: &Holder, exit: ChildExit, end: u64) {
    assert_eq!(
        holder.status().unwrap(),
        Status::Exited(ExitRecord {
            exit,
            end,
            input_failed: false,
        })
    );
}

fn segments(dir: &TempDir, holder: &Holder) -> Vec<PathBuf> {
    let mut paths: Vec<_> = fs::read_dir(dir.path().join(holder.id().as_str()))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| {
            path.file_name()
                .unwrap()
                .as_encoded_bytes()
                .starts_with(b"out-")
        })
        .collect();
    paths.sort();
    paths
}

fn first_published(dir: &Path) -> Holder {
    let deadline = Instant::now() + HANG;
    loop {
        for entry in fs::read_dir(dir).unwrap() {
            let name = entry.unwrap().file_name().into_string().unwrap();
            if !name.starts_with(".start-") {
                return Holder::open(dir, &name.parse().unwrap()).unwrap();
            }
        }
        assert!(Instant::now() < deadline, "test hung: no holder published");
    }
}

#[test]
fn reserved_id_is_rejected_before_launch() {
    let dir = directory();
    let starter = Starter::new(dir.path().join("missing"), dir.path(), TICKER);
    assert_eq!(
        starter.start_excluding(|_| true).unwrap_err().kind(),
        io::ErrorKind::AlreadyExists
    );
}

#[test]
fn registered_child_sees_its_directory_and_search_path() {
    let dir = directory();
    let work = dir.path().join("working directory");
    fs::create_dir(&work).unwrap();
    let holder = shell(
        &dir,
        r#"read id < registered; echo "$id"; echo "$PATH"; pwd -P"#,
    )
    .current_dir(&work)
    .search_path("/some/bin:/other/bin")
    .start_registered(|id| fs::write(work.join("registered"), format!("{id}\n")))
    .unwrap();
    let cwd = work.canonicalize().unwrap();
    assert_eq!(
        rest(holder.follow(0).unwrap()),
        format!("{}\n/some/bin:/other/bin\n{}\n", holder.id(), cwd.display()).as_bytes()
    );
}

#[test]
fn holder_closes_descriptors_its_starter_leaked() {
    let dir = directory();
    let (_reader, writer) = io::pipe().unwrap();
    // Keep clear of descriptors the shell might reuse.
    let leaked = fcntl_dupfd_cloexec(&writer, 64).unwrap();
    fcntl_setfd(&leaked, FdFlags::empty()).unwrap();
    let starter = shell(
        &dir,
        "if [ -e /dev/fd/$1 ]; then echo leaked; else echo closed; fi",
    )
    .arg("sh")
    .arg(leaked.as_raw_fd().to_string());
    let (holder, _guard) = start(&starter);
    assert_eq!(rest(holder.follow(0).unwrap()), b"closed\n");
}

#[test]
fn holder_leaves_its_starters_session_and_outlives_it() {
    let dir = directory();
    let mut shell = Command::new("/bin/sh")
        .args(["-c", "\"$@\" & wait", "sh", HOLD])
        .arg(dir.path())
        .args(["abcdefgh", TICKER, "--interval", "20"])
        .stdin(Stdio::null())
        .process_group(0)
        .spawn()
        .unwrap();
    let starter = pid(shell.id());
    let _shell = Kill(starter);
    let holder = first_published(dir.path());
    let leader = pid(holder.pid());
    let child = pid(holder.child());
    let _guard = [Kill(child), Kill(leader)];
    assert_eq!(getsid(Some(leader)).unwrap(), leader);
    assert_eq!(getpgid(Some(leader)).unwrap(), leader);
    assert_ne!(getsid(Some(starter)).unwrap(), leader);
    assert_ne!(getpgid(Some(starter)).unwrap(), leader);
    assert_eq!(getsid(Some(child)).unwrap(), leader);
    let mut output = holder.follow(0).unwrap();
    expect(&mut output, b"tick 1\n");
    kill_process_group(starter, Signal::KILL).unwrap();
    shell.wait().unwrap();
    assert_eq!(holder.status().unwrap(), Status::Running);
    expect(&mut output, b"tick 2\ntick 3\n");
    test_kill_process(child).unwrap();
    // This reply, unlike a tick, cannot already have been buffered before the kill.
    holder.input().unwrap().write_all(b"exit\n").unwrap();
    assert!(rest(output).ends_with(b"echo exit\n"));
}

#[test]
fn opener_can_use_a_holder_as_soon_as_it_is_published() {
    for _ in 0..20 {
        let dir = directory();
        let path = dir.path().to_owned();
        let opener = thread::spawn(move || {
            let holder = first_published(&path);
            assert_eq!(holder.status().unwrap(), Status::Running);
            holder.input().unwrap().write_all(b"x\n").unwrap();
            expect(&mut holder.follow(0).unwrap(), b"tick 1\necho x\n");
            holder
        });
        let (holder, _guard) = start(&quiet(&dir));
        assert_eq!(opener.join().unwrap().id(), holder.id());
        let meta = fs::metadata(dir.path().join(holder.id().as_str())).unwrap();
        assert_eq!(meta.permissions().mode() & 0o777, 0o700);
    }
}

#[test]
fn output_reads_back_from_every_offset_across_segments() {
    let dir = directory();
    let (holder, _guard) = start(&quiet(&dir).segment_size(16));
    let mut follower = holder.follow(0).unwrap();
    let mut input = holder.input().unwrap();
    let bytes = guarded("reading across segments", move || {
        let mut expected = b"tick 1\n".to_vec();
        for n in 1..=30 {
            writeln!(input, "{n}").unwrap();
            writeln!(expected, "echo {n}").unwrap();
        }
        expect(&mut follower, &expected);
        input.write_all(b"exit 0\n").unwrap();
        assert_eq!(rest(&mut follower), b"echo exit 0\n");
        expected.extend(b"echo exit 0\n");
        assert_eq!(follower.position(), expected.len() as u64);
        expected
    });
    assert!(segments(&dir, &holder).len() > 10);
    exited(&holder, ChildExit::Code(0), bytes.len() as u64);
    for offset in 0..=bytes.len() {
        assert_eq!(
            rest(holder.follow(offset as u64).unwrap()),
            &bytes[offset..],
            "offset {offset}"
        );
    }
}

#[test]
fn stderr_between_stdout_fragments_is_drained_without_advancing_offsets() {
    let dir = directory();
    let (holder, _guard) = start(&shell(
        &dir,
        r"printf first; dd if=/dev/zero bs=65536 count=8 >&2 2>/dev/null
          echo second; exec 1>&-; printf 'end\377' >&2",
    ));
    let mut output = holder.follow(0).unwrap();
    guarded("draining stderr", move || {
        assert_eq!(rest(&mut output), b"firstsecond\n");
        assert_eq!(output.position(), 12);
    });
    exited(&holder, ChildExit::Code(0), 12);
    assert_eq!(rest(holder.follow(5).unwrap()), b"second\n");
    assert_eq!(
        holder.stderr_tail().unwrap(),
        "\0".repeat(4092) + "end\u{fffd}"
    );
}

#[test]
fn output_written_without_a_follower_reads_back_from_the_saved_offset() {
    let dir = directory();
    let (holder, _guard) = start(&quiet(&dir).segment_size(16));
    let mut follower = holder.follow(0).unwrap();
    guarded("reading output written while detached", move || {
        expect(&mut follower, b"tick 1\n");
        let offset = follower.position();
        drop(follower);
        let marker = b"written while nobody was following\n";
        holder.input().unwrap().write_all(marker).unwrap();
        let end = offset + (b"echo ".len() + marker.len()) as u64;
        let stored = || -> u64 {
            let sizes = segments(&dir, &holder).into_iter();
            sizes.map(|p| p.metadata().unwrap().len()).sum()
        };
        while stored() < end {
            thread::sleep(Duration::from_millis(10));
        }
        assert!(
            dir.path()
                .join(holder.id().as_str())
                .join("out-16")
                .is_file(),
            "the marker did not cross the segment boundary at 16"
        );
        let mut follower = holder.follow(offset).unwrap();
        expect(&mut follower, &[b"echo ", &marker[..]].concat());
        assert_eq!(follower.position(), end);
    });
}

fn lone_write(starter: &Starter) {
    let (holder, _guard) = start(starter);
    let mut follower = holder.follow(3).unwrap();
    let mut input = holder.input().unwrap();
    guarded("waiting for a lone write", move || {
        expect(&mut follower, b"k 1\n");
        input.write_all(b"a\n").unwrap();
        expect(&mut follower, b"echo a\n");
    });
}

#[test]
fn follower_hears_a_lone_write() {
    let dir = directory();
    lone_write(&quiet(&dir));
}

#[test]
fn follower_hears_output_in_a_new_segment() {
    let dir = directory();
    lone_write(&quiet(&dir).segment_size(7));
}

#[test]
fn input_connections_reach_the_same_child_in_order() {
    let dir = directory();
    // cat exits at end of file, which would cut the output short.
    let (holder, _guard) = start(&Starter::new(HOLD, dir.path(), "/bin/cat"));
    let mut follower = holder.follow(0).unwrap();
    let writer = holder.clone();
    guarded("forwarding input from three connections", move || {
        let bytes = vec![42; 512 * 1024];
        let mut first = writer.input().unwrap();
        first.write_all(b"start\n").unwrap();
        expect(&mut follower, b"start\n");
        // The holder leaves this one in the backlog until the first disconnects.
        let mut queued = writer.input().unwrap();
        queued.write_all(b"queued\n").unwrap();
        first.write_all(&bytes).unwrap();
        first.write_all(b"caf\xc3\xa9 \xff\n").unwrap();
        drop(first);
        drop(queued);
        writer.input().unwrap().write_all(b"marker\n").unwrap();
        expect(&mut follower, &bytes);
        expect(&mut follower, b"caf\xc3\xa9 \xff\nqueued\nmarker\n");
    });
    assert_eq!(holder.status().unwrap(), Status::Running);
}

#[test]
fn broken_input_stops_the_child_and_records_the_failure() {
    let dir = directory();
    let (holder, _guard) = start(&shell(
        &dir,
        "exec 0</dev/null; echo ready; exec tail -f /dev/null",
    ));
    let mut follower = holder.follow(0).unwrap();
    expect(&mut follower, b"ready\n");
    holder.input().unwrap().write_all(b"input\n").unwrap();
    assert_eq!(
        guarded("stopping on broken stdin", move || rest(follower)),
        b""
    );
    assert_eq!(
        holder.status().unwrap(),
        Status::Exited(ExitRecord {
            exit: ChildExit::Signal(15),
            end: 6,
            input_failed: true,
        })
    );
}

#[test]
fn child_that_ignores_input_still_writes_and_stops() {
    let dir = directory();
    let gates = directory();
    let gate = gates.path().join("gate");
    let (holder, _guard) = start(
        &shell(
            &dir,
            r#"mkfifo "$1"; echo ready; read go < "$1"; echo after; exec tail -f /dev/null"#,
        )
        .arg("sh")
        .arg(&gate),
    );
    let mut follower = holder.follow(0).unwrap();
    let ctl = dir.path().join(holder.id().as_str()).join("ctl");
    let stopper = holder.clone();
    guarded("writing and stopping with input backed up", move || {
        expect(&mut follower, b"ready\n");
        let mut input = stopper.input().unwrap();
        input.set_nonblocking(true).unwrap();
        let bytes = [0; 8192];
        let mut written = 0;
        let mut checked = false;
        loop {
            match input.write(&bytes) {
                Ok(n @ 1..) => {
                    written += n;
                    assert!(written < 4 << 20, "input did not apply backpressure");
                    checked = false;
                }
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                    if checked {
                        break;
                    }
                    // A full socket alone might mean the holder hasn't pumped yet.
                    // Two successive ctl replies put at least one pump between attempts.
                    for _ in 0..2 {
                        expect(&mut UnixStream::connect(&ctl).unwrap(), b"6\n");
                    }
                    checked = true;
                }
                other => panic!("writing to the holder: {other:?}"),
            }
        }
        fs::write(gate, b"go\n").unwrap();
        expect(&mut follower, b"after\n");
        stopper.stop().unwrap();
        assert_eq!(rest(follower), b"");
    });
    exited(&holder, ChildExit::Signal(15), 12);
}

#[test]
fn holder_releases_its_lock_before_closing_control_connections() {
    let dir = directory();
    let (holder, _guard) = start(&shell(&dir, "read line"));
    let path = dir.path().join(holder.id().as_str());
    guarded("waiting for control EOF", move || {
        let lock = fs::File::open(path.join("lock")).unwrap();
        let mut watchers = Vec::new();
        for _ in 0..32 {
            let mut stream = UnixStream::connect(path.join("ctl")).unwrap();
            expect(&mut stream, b"0\n");
            watchers.push(stream);
        }
        holder.input().unwrap().write_all(b"done\n").unwrap();
        assert_eq!(watchers[0].read(&mut [0]).unwrap(), 0);
        lock.try_lock_shared().unwrap();
    });
}

#[test]
fn stop_ends_the_child_and_the_exit_record_follows_its_output() {
    let dir = directory();
    let (holder, _guard) = start(&Starter::new(HOLD, dir.path(), TICKER).args(["--interval", "1"]));
    let mut follower = holder.follow(0).unwrap();
    let mut output = vec![0; 50];
    follower.read_exact(&mut output).unwrap();
    holder.stop().unwrap();
    follower.read_to_end(&mut output).unwrap();
    exited(&holder, ChildExit::Signal(15), output.len() as u64);
    let recorded: u64 = segments(&dir, &holder)
        .iter()
        .map(|p| p.metadata().unwrap().len())
        .sum();
    assert_eq!(recorded, output.len() as u64);
    for (i, line) in str::from_utf8(&output)
        .unwrap()
        .split_inclusive('\n')
        .enumerate()
    {
        assert_eq!(line, format!("tick {}\n", i + 1));
    }
    assert_eq!(test_kill_process(pid(holder.child())), Err(Errno::SRCH));
}

#[test]
fn exit_record_counts_output_written_just_before_exit() {
    let dir = directory();
    let gates = directory();
    let gate = gates.path().join("gate");
    let holder = shell(
        &dir,
        r#"mkfifo "$1"; (read go < "$1"; echo late) & echo last; exit 7"#,
    )
    .arg("sh")
    .arg(&gate)
    .output_grace(HANG)
    .start()
    .unwrap();
    let _guard = KillGroup(pid(holder.pid()));
    let child = pid(holder.child());
    let follower = holder.follow(0).unwrap();
    let output = guarded("waiting for output after reap", move || {
        while test_kill_process(child) != Err(Errno::SRCH) {
            thread::sleep(Duration::from_millis(10));
        }
        fs::write(gate, b"go\n").unwrap();
        rest(follower)
    });
    assert_eq!(output, b"last\nlate\n");
    exited(&holder, ChildExit::Code(7), 10);
}

#[test]
fn killed_holder_is_lost_while_its_child_runs() {
    let dir = directory();
    let (holder, _guard) = start(&shell(&dir, "echo started; exec tail -f /dev/null"));
    expect(&mut holder.follow(0).unwrap(), b"started\n");
    kill_process(pid(holder.pid()), Signal::KILL).unwrap();
    assert_eq!(rest(holder.follow(0).unwrap()), b"started\n");
    assert_eq!(holder.status().unwrap(), Status::Lost);
    test_kill_process(pid(holder.child())).unwrap();
}

#[test]
fn removing_closed_segments_keeps_later_offsets_and_the_current_segment() {
    let dir = directory();
    let (holder, _guard) = start(&quiet(&dir).segment_size(16));
    let mut input = holder.input().unwrap();
    input.write_all(&b"aaaaaaaa\n".repeat(5)).unwrap();
    let mut bytes = b"tick 1\n".to_vec();
    bytes.extend(b"echo aaaaaaaa\n".repeat(5));
    expect(&mut holder.follow(0).unwrap(), &bytes);
    let names = || {
        segments(&dir, &holder)
            .into_iter()
            .map(|p| p.file_name().unwrap().to_owned())
            .collect::<Vec<_>>()
    };
    assert_eq!(names(), ["out-0", "out-16", "out-32", "out-48", "out-64"]);
    holder.remove_closed_segments(40).unwrap();
    assert_eq!(names(), ["out-32", "out-48", "out-64"]);
    expect(&mut holder.follow(40).unwrap(), &bytes[40..]);
    assert_eq!(
        holder.follow(0).unwrap_err().kind(),
        io::ErrorKind::NotFound
    );
    holder.remove_closed_segments(u64::MAX).unwrap();
    assert_eq!(names(), ["out-64"]);
    let mut follower = holder.follow(64).unwrap();
    expect(&mut follower, &bytes[64..]);
    input.write_all(b"b\n").unwrap();
    expect(&mut follower, b"echo b\n");
}

#[test]
fn format_1_fixture_is_rejected_and_kept() {
    let dir = Path::new("tests/fixtures/v1");
    let error = Holder::open(dir, &"fixture2".parse().unwrap()).unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::Unsupported);
    assert_eq!(fs::read(dir.join("fixture2/version")).unwrap(), b"1\n");
}

#[test]
fn format_2_fixture_is_rejected_and_kept() {
    let dir = Path::new("tests/fixtures/v2");
    let error = Holder::open(dir, &"fixture2".parse().unwrap()).unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::Unsupported);
    assert_eq!(fs::read(dir.join("fixture2/version")).unwrap(), b"2\n");
}

#[test]
fn format_3_fixture_reads_as_an_exited_holder() {
    let holder =
        Holder::open(Path::new("tests/fixtures/v3"), &"fixture2".parse().unwrap()).unwrap();
    assert_eq!(holder.stderr_tail().unwrap(), "diagnostic\n");
    assert_eq!(holder.pid(), 4242);
    assert_eq!(holder.child(), 4243);
    assert_eq!(holder.build(), "fixture");
    exited(&holder, ChildExit::Code(3), 26);
    assert_eq!(
        rest(holder.follow(0).unwrap()),
        b"tick 1\ntick 2\necho exit 3\n"
    );
    assert_eq!(rest(holder.follow(20).unwrap()), b"xit 3\n");
}

#[test]
fn stop_kills_a_child_that_ignores_sigterm() {
    let dir = directory();
    let (holder, _guard) =
        start(&shell(&dir, "trap '' TERM; echo ready; read line").kill_delay(TIMER));
    let mut follower = holder.follow(0).unwrap();
    expect(&mut follower, b"ready\n");
    let before = Instant::now();
    holder.stop().unwrap();
    assert_eq!(guarded("waiting for SIGKILL", move || rest(follower)), b"");
    assert!(before.elapsed() >= TIMER);
    exited(&holder, ChildExit::Signal(9), 6);
}

#[test]
fn exit_record_waits_the_output_grace_when_output_stays_open() {
    let dir = directory();
    let holder = shell(&dir, "tail -f /dev/null 2>/dev/null & echo $!; read line")
        .output_grace(TIMER)
        .start()
        .unwrap();
    let _guard = KillGroup(pid(holder.pid()));
    let mut output = BufReader::new(holder.follow(0).unwrap());
    let mut line = String::new();
    output.read_line(&mut line).unwrap();
    let descendant = pid(line.trim().parse().unwrap());
    let mut input = holder.input().unwrap();
    let before = Instant::now();
    input.write_all(b"exit\n").unwrap();
    assert_eq!(
        guarded("waiting for the output grace", move || rest(output)),
        b""
    );
    assert!(before.elapsed() >= TIMER);
    test_kill_process(descendant).unwrap();
    exited(&holder, ChildExit::Code(0), line.len() as u64);
}

#[test]
fn failed_exit_record_leaves_output_and_reports_lost() {
    let dir = directory();
    let (holder, _guard) = start(&quiet(&dir));
    let mut follower = holder.follow(0).unwrap();
    expect(&mut follower, b"tick 1\n");
    fs::create_dir(dir.path().join(holder.id().as_str()).join("exit.tmp")).unwrap();
    holder.input().unwrap().write_all(b"exit\n").unwrap();
    assert_eq!(rest(follower), b"echo exit\n");
    assert_eq!(holder.status().unwrap(), Status::Lost);
}

#[test]
fn failed_start_leaves_no_directory() {
    let dir = directory();
    let error = Starter::new(HOLD, dir.path(), dir.path().join("missing"))
        .start()
        .unwrap_err();
    assert!(error.to_string().contains("ur-hold:"), "{error}");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
}
