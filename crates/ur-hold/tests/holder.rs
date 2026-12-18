//! Check the published format and the kernel guarantees the holder relies on.

use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::fd::OwnedFd;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use rustix::process::{Pid, Signal, getpgid, getsid, kill_process_group, test_kill_process_group};
use tempfile::TempDir;
use ur_hold::{ChildExit, ExitRecord, Holder, Status, wait_for_start};

const HOLD: &str = env!("CARGO_BIN_EXE_ur-hold");
const HANG: Duration = Duration::from_secs(60);

fn directory() -> TempDir {
    tempfile::Builder::new()
        .prefix("ur-")
        .tempdir_in("/tmp")
        .unwrap()
}

fn pid(raw: u32) -> Pid {
    Pid::from_raw(i32::try_from(raw).unwrap()).unwrap()
}

struct Group(Child);

impl Drop for Group {
    fn drop(&mut self) {
        let _ = kill_process_group(pid(self.0.id()), Signal::KILL);
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn bound(dir: &TempDir, script: &str) -> (Group, Holder, BufReader<UnixStream>) {
    let (mut ready, writer) = UnixStream::pair().unwrap();
    ready.set_read_timeout(Some(HANG)).unwrap();
    let mut command = Command::new("/bin/sh");
    command
        .env("marker", dir.path().join("marker"))
        .args([
            "-c",
            r#"exec "$@" 9>"$marker""#,
            "sh",
            HOLD,
            "--kill-delay",
            "120000",
        ])
        .arg(dir.path())
        .args(["abcdefgh", "/bin/sh", "-c", script])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(OwnedFd::from(writer));
    let group = Group(command.spawn().unwrap());
    drop(command);
    let mut message = String::new();
    ready
        .read_to_string(&mut message)
        .expect("waiting for readiness EOF");
    assert!(message.is_empty(), "{message}");
    let holder = Holder::open(dir.path(), &"abcdefgh".parse().unwrap()).unwrap();
    assert_eq!(holder.pid(), group.0.id());
    let leader = pid(group.0.id());
    assert_eq!(getsid(Some(leader)).unwrap(), leader);
    assert_eq!(getpgid(Some(leader)).unwrap(), leader);
    let path = dir.path().join(holder.id().as_str());
    let stream = UnixStream::connect(path.join("ctl")).unwrap();
    stream.set_read_timeout(Some(HANG)).unwrap();
    let mut ctl = BufReader::new(stream);
    loop {
        let mut line = String::new();
        ctl.read_line(&mut line)
            .expect("waiting for control offset");
        let end: u64 = line
            .strip_suffix('\n')
            .expect("EOF before control offset")
            .parse()
            .unwrap();
        assert!(end <= 6);
        if end == 6 {
            break;
        }
    }
    assert_eq!(fs::read(path.join("out-0")).unwrap(), b"ready\n");
    (group, holder, ctl)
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

#[test]
fn published_sockets_reach_the_detached_child() {
    let dir = directory();
    let (mut group, holder, mut ctl) = bound(
        &dir,
        r#"if [ /dev/fd/9 -ef "$marker" ]; then printf leaked; exit 1; fi; printf 'ready\n'; read line"#,
    );
    let path = dir.path().join(holder.id().as_str());
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o700
    );
    let leader = pid(group.0.id());
    let child = pid(holder.child());
    assert_ne!(getpgid(None).unwrap(), leader);
    assert_ne!(getsid(None).unwrap(), leader);
    assert_eq!(getsid(Some(child)).unwrap(), leader);
    assert_eq!(getpgid(Some(child)).unwrap(), leader);
    assert_eq!(holder.status().unwrap(), Status::Running);
    let lock = fs::File::open(path.join("lock")).unwrap();
    let _input = holder.input().unwrap();
    ctl.get_mut().write_all(b"stop\n").unwrap();
    assert_eq!(
        ctl.read(&mut [0])
            .expect("waiting for terminal control EOF"),
        0
    );
    lock.try_lock_shared().unwrap();
    assert!(group.0.wait().unwrap().success());
    exited(&holder, ChildExit::Signal(15), 6);
}

#[test]
fn the_execed_child_does_not_inherit_the_holder_lock() {
    let dir = directory();
    let (mut group, holder, _ctl) = bound(&dir, r"printf 'ready\n'; exec tail -f /dev/null");
    let lock = fs::File::open(dir.path().join(holder.id().as_str()).join("lock")).unwrap();
    group.0.kill().unwrap();
    group.0.wait().unwrap();
    test_kill_process_group(pid(group.0.id())).unwrap();
    lock.try_lock_shared().unwrap();
    assert_eq!(holder.status().unwrap(), Status::Lost);
    assert_eq!(rest(holder.follow(0).unwrap()), b"ready\n");
}

#[test]
fn older_fixtures_are_rejected_and_kept() {
    let id = "fixture2".parse().unwrap();
    for version in [1, 2] {
        let dir = Path::new("tests/fixtures").join(format!("v{version}"));
        assert_eq!(
            Holder::open(&dir, &id).unwrap_err().kind(),
            io::ErrorKind::Unsupported
        );
        assert_eq!(
            wait_for_start(&dir, &id).unwrap_err().kind(),
            io::ErrorKind::Unsupported
        );
        assert_eq!(
            fs::read_to_string(dir.join("fixture2/version")).unwrap(),
            format!("{version}\n")
        );
    }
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
fn retirement_and_abandoned_start_cleanup_use_the_actual_names() {
    let dir = directory();
    let copy = dir.path().join("fixture2");
    fs::create_dir(&copy).unwrap();
    for entry in fs::read_dir("tests/fixtures/v3/fixture2").unwrap() {
        let entry = entry.unwrap();
        fs::copy(entry.path(), copy.join(entry.file_name())).unwrap();
    }
    let id = "fixture2".parse().unwrap();
    let holder = wait_for_start(dir.path(), &id).unwrap().unwrap();
    holder.remove_closed_segments(14).unwrap();
    assert_eq!(holder.first_retained().unwrap(), 14);
    assert_eq!(rest(holder.follow(14).unwrap()), b"echo exit 3\n");
    let pending = dir.path().join(".start-fixture2");
    fs::rename(copy, &pending).unwrap();
    assert!(wait_for_start(dir.path(), &id).unwrap().is_none());
    assert!(!pending.try_exists().unwrap());
}
