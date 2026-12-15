//! Live install gate. Uses the current user's applications, login items, and Ur state.

use std::fs::{self, File, TryLockError};
use std::io;
use std::path::PathBuf;
use std::process::{Command, Output};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rustix::io::Errno;
use rustix::process::{Pid, Signal, getuid, kill_process, test_kill_process};
use ur_protocol::{Connection, Paths, Welcome};

const HANG: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Line {
    number: u64,
    pid: i32,
    millis: u128,
}

#[test]
#[ignore = "installs Ur.app and registers a login item; run with `make test-spike`"]
fn install_sequence_keeps_the_stand_in_running() {
    if installed().exists() {
        make("uninstall");
    }
    assert!(
        !job_is_loaded(),
        "urd is registered before the first install\n{}",
        launchd_job()
    );
    handshake().expect_err("a urd answers before the first install");
    clear_spike();

    println!("Install 1 of 4: first install");
    make("install");
    let mut urd = handshake().expect("urd answers after the first install");
    assert_installed_urd(&urd);
    let mut builds = vec![urd.build.clone()];

    for install in 2..=4 {
        let stand_in = last_line("standin");
        let control = last_line("control");
        println!(
            "Install {install} of 4: replacing {urd:?}, stand-in {stand_in:?}, control {control:?}"
        );
        make("install");
        let installed_at = now_millis();
        let next = handshake().expect("urd answers after an install");
        assert_installed_urd(&next);
        assert_ne!(next.pid, urd.pid, "urd was not restarted");
        assert!(
            !builds.contains(&next.build),
            "the install did not produce a new build identifier"
        );
        assert_uninterrupted(stand_in, installed_at);
        assert_disrupted(control);
        builds.push(next.build.clone());
        urd = next;
    }

    let stand_in = last_line("standin");
    println!("Killing {urd:?} to check launchd restart");
    let pid = Pid::from_raw(i32::try_from(urd.pid).unwrap()).unwrap();
    kill_process(pid, Signal::KILL).expect("kill the installed urd");
    let relaunched = wait_for("launchd to start urd again", || {
        handshake().ok().filter(|next| next.pid != urd.pid)
    });
    assert_installed_urd(&relaunched);
    assert_eq!(
        relaunched.build, urd.build,
        "a restart of the same urd changed its build identifier"
    );
    assert_uninterrupted(stand_in, now_millis());

    println!("builds installed: {builds:?}");
    println!("{}", launchd_job());
    // Leave the bundle registered for the author's Login Items and logout checks.
}

fn handshake() -> io::Result<Welcome> {
    let connection = Connection::connect_with_timeout(
        Paths::from_env()?.socket(),
        "install-spike",
        "test",
        HANG,
    )?;
    Ok(connection.urd().clone())
}

fn installed() -> PathBuf {
    std::env::home_dir()
        .expect("home directory")
        .join("Applications/Ur.app")
}

fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis()
}

fn spike_dir() -> PathBuf {
    Paths::from_env().unwrap().state().join("spike")
}

fn clear_spike() {
    let dir = spike_dir();
    let mut locks = Vec::new();
    for name in ["standin", "control"] {
        match File::open(dir.join(name).join("lock")) {
            Ok(lock) => locks.push(lock),
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => panic!("opening {name} lock: {e}"),
        }
    }
    // A stand-in reopens its lines file on every tick and exits when it disappears.
    if let Err(e) = fs::remove_dir_all(dir)
        && e.kind() != io::ErrorKind::NotFound
    {
        panic!("removing spike state: {e}");
    }
    for lock in locks {
        wait_for("an earlier stand-in to exit", || match lock.try_lock() {
            Ok(()) => Some(()),
            Err(TryLockError::WouldBlock) => None,
            Err(TryLockError::Error(e)) => panic!("taking stand-in lock: {e}"),
        });
    }
}

/// Reads complete lines only: the last append may still be in progress.
fn lines(name: &str) -> Vec<Line> {
    let path = spike_dir().join(name).join("lines");
    let contents = match fs::read_to_string(&path) {
        Ok(contents) => contents,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Vec::new(),
        Err(error) => panic!("reading {}: {error}", path.display()),
    };
    contents
        .split_inclusive('\n')
        .filter_map(|line| line.strip_suffix('\n'))
        .map(|line| {
            let mut fields = line.split(' ');
            let parsed = Line {
                number: fields.next().unwrap().parse().expect("line number"),
                pid: fields.next().unwrap().parse().expect("stand-in PID"),
                millis: fields.next().unwrap().parse().expect("timestamp"),
            };
            assert!(fields.next().is_none(), "unexpected fields in {line:?}");
            parsed
        })
        .collect()
}

fn last_line(name: &str) -> Line {
    wait_for(&format!("a line from {name}"), || {
        lines(name).last().copied()
    })
}

fn wait_for<T>(what: &str, mut probe: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + HANG;
    loop {
        if let Some(value) = probe() {
            return value;
        }
        assert!(
            Instant::now() < deadline,
            "test hung waiting for {what}\n{}",
            launchd_job()
        );
        thread::sleep(Duration::from_millis(50));
    }
}

fn launchctl_print() -> Output {
    let job = format!("gui/{}/org.kkestell.ur", getuid().as_raw());
    Command::new("launchctl")
        .args(["print", &job])
        .output()
        .expect("run launchctl print")
}

fn launchd_job() -> String {
    let output = launchctl_print();
    String::from_utf8_lossy(if output.status.success() {
        &output.stdout
    } else {
        &output.stderr
    })
    .into_owned()
}

fn job_is_loaded() -> bool {
    launchctl_print().status.success()
}

fn make(target: &str) {
    let status = Command::new("make")
        .arg(target)
        .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
        .status()
        .expect("run make");
    assert!(
        status.success(),
        "make {target} failed: {status}\n{}",
        launchd_job()
    );
}

/// Match the socket's PID to the launch agent and its executable to the installed copy.
fn assert_installed_urd(urd: &Welcome) {
    assert_ne!(urd.build, "dev", "release build identifier missing");
    let job = launchd_job();
    let pid_line = format!("pid = {}", urd.pid);
    assert!(
        job.lines().any(|line| line.trim() == pid_line),
        "{urd:?} is not launchd's urd\n{job}"
    );
    // For BundleProgram jobs `ps -o comm=` reports the relative plist value, not the
    // executable path. Check the process's mapped text files instead.
    let output = Command::new("/usr/sbin/lsof")
        .args(["-a", "-p", &urd.pid.to_string(), "-d", "txt", "-Fn"])
        .output()
        .expect("run lsof");
    let mapped = String::from_utf8(output.stdout).unwrap();
    let executable = installed().join("Contents/MacOS/urd");
    let expected = format!("n{}", executable.display());
    assert!(
        output.status.success() && mapped.lines().any(|line| line == expected),
        "{urd:?} does not map {}\n{mapped}{}\n{job}",
        executable.display(),
        String::from_utf8_lossy(&output.stderr)
    );
}

/// Check every line across the install, through a line written after `since`.
fn assert_uninterrupted(before: Line, since: u128) {
    let history = wait_for("the stand-in to keep writing", || {
        let history = lines("standin");
        history
            .last()
            .is_some_and(|line| line.millis > since)
            .then_some(history)
    });
    let start = history
        .iter()
        .position(|line| *line == before)
        .expect("pre-install line disappeared");
    for pair in history[start..].windows(2) {
        let (a, b) = (pair[0], pair[1]);
        assert_eq!(b.pid, before.pid, "stand-in restarted: {pair:?}");
        assert_eq!(b.number, a.number + 1, "stand-in skipped a line: {pair:?}");
    }
}

/// The control stays in the daemon's process group and must not survive replacement.
fn assert_disrupted(before: Line) {
    let old = Pid::from_raw(before.pid).unwrap();
    wait_for("a replacement control and the old control's exit", || {
        let current = lines("control").last().copied()?;
        (current.pid != before.pid && test_kill_process(old) == Err(Errno::SRCH)).then_some(())
    });
}
