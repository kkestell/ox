//! Exercise the published format and both binaries, independently of `urd`.

use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use rustix::io::{FdFlags, fcntl_dupfd_cloexec, fcntl_setfd};
use rustix::process::{Pid, Signal, getpgid, getsid, kill_process, kill_process_group};
use tempfile::{TempDir, tempdir_in};
use ur_hold::{ChildExit, ExitRecord, Holder, Starter, Status};

const HOLD: &str = env!("CARGO_BIN_EXE_ur-hold");
const TICKER: &str = env!("CARGO_BIN_EXE_ur-ticker");
const HANG: Duration = Duration::from_secs(60);

fn pid(raw: u32) -> Pid {
    Pid::from_raw(i32::try_from(raw).unwrap()).unwrap()
}

fn guarded(
    holder: Holder,
    run: impl FnOnce(&Holder) -> io::Result<()> + Send + 'static,
) -> io::Result<()> {
    let group = pid(holder.pid());
    let (done, wait) = mpsc::channel();
    let worker = thread::spawn(move || {
        let _ = done.send(run(&holder));
    });
    let result = wait.recv_timeout(HANG);
    if !matches!(result, Ok(Ok(()))) {
        let _ = kill_process_group(group, Signal::KILL);
    }
    let result = result.expect("holder test timed out or panicked");
    worker.join().unwrap();
    result
}

fn shell(dir: &TempDir, script: &str) -> Starter {
    Starter::new(HOLD, dir.path(), "/bin/sh")
        .args(["-c", script])
        .kill_delay(HANG)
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

fn exited(holder: &Holder, exit: ChildExit, end: u64, input_failed: bool) {
    let record = ExitRecord {
        exit,
        end,
        input_failed,
    };
    assert_eq!(holder.status().unwrap(), Status::Exited(record));
}

#[test]
fn ticker_version_reports_the_build_without_ticking() -> io::Result<()> {
    let output = Command::new(TICKER).arg("--version").output()?;
    assert!(output.status.success());
    assert_eq!(output.stdout, b"ur-ticker dev\n");
    Ok(())
}

#[test]
fn reserved_id_and_failed_launch_leave_no_directory() -> io::Result<()> {
    let dir = tempdir_in("/tmp")?;
    let missing = dir.path().join("missing");
    let starter = Starter::new(&missing, dir.path(), TICKER);
    let error = starter.start_excluding(|_| true).unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::AlreadyExists);
    let error = Starter::new(HOLD, dir.path(), missing).start().unwrap_err();
    assert!(error.to_string().contains("ur-hold:"), "{error}");
    assert_eq!(fs::read_dir(dir.path())?.count(), 0);
    Ok(())
}

#[test]
fn registered_child_sees_its_directory_and_search_path() -> io::Result<()> {
    let dir = tempdir_in("/tmp")?;
    let work = dir.path().join("working directory");
    fs::create_dir(&work)?;
    let (_reader, writer) = io::pipe()?;
    let leaked = fcntl_dupfd_cloexec(&writer, 64)?;
    fcntl_setfd(&leaked, FdFlags::empty())?;
    let script = r#"test ! -e /dev/fd/$1 || exit 1
        read id < registered; echo "$id"; echo "$PATH"; pwd -P"#;
    let holder = shell(&dir, script)
        .args(["sh", &leaked.as_raw_fd().to_string()])
        .current_dir(&work)
        .search_path("/some/bin:/other/bin")
        .start_registered(|id| {
            assert!(!dir.path().join(id.as_str()).try_exists()?);
            assert!(!dir.path().join(format!(".start-{id}")).try_exists()?);
            fs::write(work.join("registered"), format!("{id}\n"))
        })?;
    drop(leaked);
    guarded(holder, move |h| {
        let cwd = work.canonicalize()?;
        let expected = format!("{}\n/some/bin:/other/bin\n{}\n", h.id(), cwd.display());
        assert_eq!(rest(h.follow(0)?), expected.as_bytes());
        Ok(())
    })
}

struct StarterShell(Child);

impl Drop for StarterShell {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn holder_leaves_its_starters_session_and_outlives_it() -> io::Result<()> {
    let dir = tempdir_in("/tmp")?;
    let mut shell = StarterShell(
        Command::new("/bin/sh")
            .args(["-c", "\"$@\" & wait", "sh", HOLD])
            .arg(dir.path())
            .args(["abcdefgh", TICKER, "--interval", "20"])
            .stdin(Stdio::null())
            .process_group(0)
            .spawn()?,
    );
    let path = dir.path().join("abcdefgh");
    let deadline = Instant::now() + HANG;
    while !path.try_exists()? {
        assert!(Instant::now() < deadline, "no holder published");
        thread::yield_now();
    }
    let holder = Holder::open(dir.path(), &"abcdefgh".parse()?)?;
    guarded(holder, move |h| {
        assert_eq!(path.metadata()?.permissions().mode() & 0o777, 0o700);
        assert_eq!(h.status()?, Status::Running);
        let starter = Pid::from_child(&shell.0);
        let leader = pid(h.pid());
        assert_eq!(getsid(Some(leader))?, leader);
        assert_eq!(getpgid(Some(leader))?, leader);
        assert_ne!(getsid(Some(starter))?, leader);
        assert_ne!(getpgid(Some(starter))?, leader);
        assert_eq!(getsid(Some(pid(h.child())))?, leader);
        let mut output = h.follow(0)?;
        expect(&mut output, b"tick 1\n");
        kill_process_group(starter, Signal::KILL)?;
        shell.0.wait()?;
        expect(&mut output, b"tick 2\n");
        h.input()?.write_all(b"exit 7\n")?;
        let bytes = rest(output);
        let ticks = bytes.strip_suffix(b"echo exit 7\n").unwrap();
        for (n, line) in ticks.split_inclusive(|&b| b == b'\n').enumerate() {
            assert_eq!(line, format!("tick {}\n", n + 3).as_bytes());
        }
        exited(h, ChildExit::Code(7), 14 + bytes.len() as u64, false);
        Ok(())
    })
}

#[test]
fn input_connections_reach_the_same_child_in_order() -> io::Result<()> {
    let dir = tempdir_in("/tmp")?;
    let holder = Starter::new(HOLD, dir.path(), "/bin/cat")
        .segment_size(4)
        .kill_delay(HANG)
        .start()?;
    let path = dir.path().join(holder.id().as_str());
    guarded(holder, move |h| {
        let mut ctl = BufReader::new(UnixStream::connect(path.join("ctl"))?);
        expect(&mut ctl, b"0\n");
        let lock = fs::File::open(path.join("lock"))?;
        let mut first = h.input()?;
        first.write_all(b"abc")?;
        let mut output = h.follow(1)?;
        expect(&mut output, b"bc");
        let mut queued = h.input()?;
        queued.write_all(b"Q")?;
        first.write_all(b"d")?;
        expect(&mut output, b"d");
        first.write_all(b"e")?;
        expect(&mut output, b"e");
        let offset = output.position();
        assert_eq!(offset, 5);
        drop(output);
        first.write_all(b"f\xffh")?;
        drop(first);
        drop(queued);
        h.input()?.write_all(b"ij")?;

        let mut end = 0;
        while end < 11 {
            let mut line = String::new();
            ctl.read_line(&mut line)?;
            let next: u64 = line.strip_suffix('\n').unwrap().parse().unwrap();
            assert!(end < next && next <= 11);
            end = next;
        }
        let mut output = h.follow(offset)?;
        expect(&mut output, b"f\xffhQij");
        assert_eq!(h.status()?, Status::Running);
        h.stop()?;
        assert_eq!(rest(ctl), b"");
        lock.try_lock_shared().unwrap();
        assert_eq!(rest(output), b"");
        exited(h, ChildExit::Signal(15), 11, false);

        let bytes = b"abcdef\xffhQij";
        for offset in 0..=bytes.len() {
            assert_eq!(rest(h.follow(offset as u64)?), &bytes[offset..]);
        }
        h.remove_closed_segments(6)?;
        assert_eq!(h.first_retained()?, 4);
        assert_eq!(h.follow(3).unwrap_err().kind(), io::ErrorKind::NotFound);
        assert_eq!(rest(h.follow(4)?), &bytes[4..]);
        h.remove_closed_segments(u64::MAX)?;
        assert_eq!(h.first_retained()?, 8);
        assert_eq!(rest(h.follow(8)?), b"Qij");
        Ok(())
    })
}

#[test]
fn stderr_between_stdout_fragments_is_drained_without_advancing_offsets() -> io::Result<()> {
    let dir = tempdir_in("/tmp")?;
    let holder = shell(
        &dir,
        r"printf first; dd if=/dev/zero bs=65536 count=8 >&2 2>/dev/null
          echo second; exec 1>&-; printf 'end\377' >&2",
    )
    .start()?;
    guarded(holder, |h| {
        let mut output = h.follow(0)?;
        assert_eq!(rest(&mut output), b"firstsecond\n");
        assert_eq!(output.position(), 12);
        exited(h, ChildExit::Code(0), 12, false);
        assert_eq!(h.stderr_tail()?, "\0".repeat(4092) + "end\u{fffd}");
        Ok(())
    })
}

#[test]
fn broken_input_stops_the_child_and_records_the_failure() -> io::Result<()> {
    let dir = tempdir_in("/tmp")?;
    let holder = shell(&dir, "exec 0</dev/null; echo ready; exec tail -f /dev/null").start()?;
    guarded(holder, |h| {
        let mut output = h.follow(0)?;
        expect(&mut output, b"ready\n");
        h.input()?.write_all(b"input\n")?;
        assert_eq!(rest(output), b"");
        exited(h, ChildExit::Signal(15), 6, true);
        Ok(())
    })
}

#[test]
fn child_that_ignores_input_still_writes_and_stops() -> io::Result<()> {
    let dir = tempdir_in("/tmp")?;
    let gate = dir.path().join("gate");
    let holder = shell(
        &dir,
        r#"mkfifo "$1"; echo ready; read go < "$1"; echo after; exec tail -f /dev/null"#,
    )
    .arg("sh")
    .arg(&gate)
    .start()?;
    let ctl = dir.path().join(holder.id().as_str()).join("ctl");
    guarded(holder, move |h| {
        let mut output = h.follow(0)?;
        expect(&mut output, b"ready\n");
        let mut input = h.input()?;
        input.set_nonblocking(true)?;
        loop {
            let full = io::copy(&mut io::repeat(0), &mut input).unwrap_err();
            assert_eq!(full.kind(), io::ErrorKind::WouldBlock);
            // Two control replies put at least one pump between blocked writes.
            for _ in 0..2 {
                expect(&mut UnixStream::connect(&ctl)?, b"6\n");
            }
            if let Err(error) = input.write(&[0]) {
                assert_eq!(error.kind(), io::ErrorKind::WouldBlock);
                break;
            }
        }
        fs::write(gate, b"go\n")?;
        expect(&mut output, b"after\n");
        h.stop()?;
        assert_eq!(rest(output), b"");
        exited(h, ChildExit::Signal(15), 12, false);
        Ok(())
    })
}

#[test]
fn killed_holder_is_lost_while_its_child_runs() -> io::Result<()> {
    let dir = tempdir_in("/tmp")?;
    let holder = shell(&dir, "echo started; exec tail -f /dev/null").start()?;
    guarded(holder, |h| {
        expect(&mut h.follow(0)?, b"started\n");
        kill_process(pid(h.pid()), Signal::KILL)?;
        assert_eq!(rest(h.follow(0)?), b"started\n");
        assert_eq!(h.status()?, Status::Lost);
        kill_process(pid(h.child()), Signal::KILL)?;
        Ok(())
    })
}

#[test]
fn exit_record_waits_the_output_grace_when_output_stays_open() -> io::Result<()> {
    let dir = tempdir_in("/tmp")?;
    let holder = shell(&dir, "exec 2>&-; tail -f /dev/null & echo $!; read line")
        .output_grace(Duration::ZERO)
        .start()?;
    guarded(holder, |h| {
        let mut output = BufReader::new(h.follow(0)?);
        let mut line = String::new();
        output.read_line(&mut line)?;
        let descendant = pid(line.trim().parse().unwrap());
        h.input()?.write_all(b"exit\n")?;
        assert_eq!(rest(output), b"");
        exited(h, ChildExit::Code(0), line.len() as u64, false);
        kill_process(descendant, Signal::KILL)?;
        Ok(())
    })
}

#[test]
fn failed_exit_record_leaves_output_and_reports_lost() -> io::Result<()> {
    for obstruction in ["exit.tmp", "stderr"] {
        let dir = tempdir_in("/tmp")?;
        let holder = shell(&dir, "read go; printf last; printf tail >&2").start()?;
        let path = dir.path().join(holder.id().as_str());
        guarded(holder, move |h| {
            fs::create_dir(path.join(obstruction))?;
            h.input()?.write_all(b"go\n")?;
            assert_eq!(rest(h.follow(0)?), b"last");
            assert_eq!(h.status()?, Status::Lost);
            assert!(!path.join("exit").try_exists()?);
            if obstruction == "exit.tmp" {
                assert_eq!(h.stderr_tail()?, "tail");
            }
            Ok(())
        })?;
    }
    Ok(())
}

#[test]
fn old_formats_are_rejected_and_kept() -> io::Result<()> {
    for version in [1, 2] {
        let dir = Path::new("tests/fixtures").join(format!("v{version}"));
        let error = Holder::open(&dir, &"fixture2".parse()?).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::Unsupported);
        assert_eq!(
            fs::read_to_string(dir.join("fixture2/version"))?,
            format!("{version}\n")
        );
        assert_eq!(fs::read(dir.join("fixture2/out-0"))?, b"tick 1\ntick 2\n");
        assert_eq!(fs::read(dir.join("fixture2/out-14"))?, b"echo exit 3\n");
    }
    Ok(())
}

#[test]
fn format_3_fixture_reads_as_an_exited_holder() -> io::Result<()> {
    let holder = Holder::open(Path::new("tests/fixtures/v3"), &"fixture2".parse()?)?;
    assert_eq!(holder.stderr_tail()?, "diagnostic\n");
    assert_eq!(holder.pid(), 4242);
    assert_eq!(holder.child(), 4243);
    assert_eq!(holder.build(), "fixture");
    exited(&holder, ChildExit::Code(3), 26, false);
    assert_eq!(rest(holder.follow(0)?), b"tick 1\ntick 2\necho exit 3\n");
    assert_eq!(rest(holder.follow(20)?), b"xit 3\n");
    Ok(())
}
