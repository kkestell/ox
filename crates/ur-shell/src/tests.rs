use std::cell::Cell;
use std::os::unix::process::ExitStatusExt;

use rustix::process::test_kill_process;
use tempfile::TempDir;

use super::*;

const HANG: Duration = Duration::from_mins(1);

struct Run {
    dir: TempDir,
    shell: Shell,
    ended: Receiver<ExitStatus>,
}

fn run(script: &str, stdin: bool) -> Run {
    let dir = tempfile::tempdir().unwrap();
    let mut bash = Command::new("bash");
    bash.args(["-c", script]).current_dir(dir.path());
    let (tx, ended) = mpsc::channel();
    let log = dir.path().join("log");
    let shell = Shell::start(bash, stdin, &log, move |status| {
        let _ = tx.send(status);
    });
    Run {
        shell: shell.unwrap(),
        dir,
        ended,
    }
}

impl Run {
    fn status(&self) -> ExitStatus {
        self.ended.recv_timeout(HANG).expect("test hung")
    }

    /// The process whose ID is in `file`, once the script has written it.
    fn process(&self, file: &str) -> Pid {
        let deadline = Instant::now() + HANG;
        loop {
            let text = fs::read_to_string(self.dir.path().join(file)).unwrap_or_default();
            if let Some(pid) = text.strip_suffix('\n') {
                return Pid::from_raw(pid.parse().unwrap()).unwrap();
            }
            assert!(Instant::now() < deadline, "test hung");
            thread::sleep(POLL);
        }
    }
}

#[test]
fn output_is_both_streams_and_a_long_one_names_its_file() {
    let short = run("echo out; echo err >&2; read -r line; exit 3", false);
    assert_eq!(short.status().code(), Some(3));
    assert_eq!(short.shell.output(), "out\nerr\n");

    let cut = run("echo first; head -c 20000 /dev/zero; echo last", false);
    assert!(cut.status().success());
    let output = cut.shell.output();
    let log = cut.dir.path().join("log");
    let note = format!(
        "\n[3627 bytes left out. All of it is in {}]\n",
        log.display()
    );
    assert!(output.starts_with("first\n") && output.ends_with("last\n"));
    assert!(output.contains(&note));
    assert_eq!(fs::metadata(&log).unwrap().len(), 20_011);
    drop(cut.shell);
    assert!(!log.exists());

    // Both cuts fall inside a character.
    let print = "head -c 8191 /dev/zero; printf πππ; head -c 8191 /dev/zero";
    let split = run(print, false);
    assert!(split.status().success());
    let output = split.shell.output();
    assert!(!output.contains('\u{fffd}'));
    assert!(output.contains("\n[6 bytes left out."));
}

#[test]
fn a_group_runs_until_only_the_unreaped_are_left() {
    let mut bash = Command::new("bash");
    let script = "read -r line < in & exit";
    bash.args(["-c", script]).process_group(0);
    let dir = tempfile::tempdir().unwrap();
    let fifo = dir.path().join("in");
    let made = Command::new("mkfifo").arg(&fifo).status().unwrap();
    assert!(made.success());
    let mut leader = bash.current_dir(dir.path()).spawn().unwrap();
    let group = Pid::from_child(&leader);
    let exited = WaitIdOptions::EXITED | WaitIdOptions::NOWAIT;
    waitid(WaitId::Pid(group), exited).unwrap();
    assert!(running(group));
    fs::write(&fifo, "\n").unwrap();
    let deadline = Instant::now() + HANG;
    while running(group) {
        assert!(Instant::now() < deadline, "test hung");
        thread::sleep(POLL);
    }
    assert!(leader.wait().unwrap().success());
}

#[test]
fn what_a_command_leaves_running_ends_with_it() {
    let left = run("sleep 1000 & echo $! > pid", false);
    let pid = left.process("pid");
    assert!(left.status().success());
    test_kill_process(pid).unwrap_err();
}

#[test]
fn stop_ends_the_group_even_if_it_ignores_the_request() {
    let polite = run("echo $$ > pid; sleep 1000; true", false);
    polite.process("pid");
    polite.shell.stop();
    assert_eq!(polite.status().signal(), Some(Signal::TERM.as_raw()));

    let script = "trap '' TERM; sleep 1000 & echo $! > pid; wait";
    let stubborn = run(script, false);
    let pid = stubborn.process("pid");
    stubborn.shell.stop();
    assert_eq!(stubborn.status().signal(), Some(Signal::KILL.as_raw()));
    // Killed with its parent gone, it stays until the system reaps it.
    let deadline = Instant::now() + HANG;
    while test_kill_process(pid).is_ok() {
        assert!(Instant::now() < deadline, "test hung");
        thread::sleep(POLL);
    }
}

#[test]
fn input_reaches_the_command_until_closed() {
    let never = || false;
    let cat = run("cat", true);
    cat.shell.write("one\n", false, never).unwrap();
    cat.shell.write("two", true, never).unwrap();
    assert!(cat.status().success());
    assert_eq!(cat.shell.output(), "one\ntwo");
    let closed = cat.shell.write("three", false, never).unwrap_err();
    assert_eq!(closed.to_string(), "the command’s stdin is closed");

    let deaf = run("sleep 1000", true);
    let text = "x".repeat(1 << 20);
    let checks = Cell::new(0);
    let later = || checks.replace(checks.get() + 1) > 1;
    let stalled = deaf.shell.write(&text, true, later).unwrap_err();
    let stalled = stalled.to_string();
    assert!(stalled.starts_with("wrote ") && stalled.ends_with("cancelled"));
    deaf.shell.stop();
    deaf.status();

    let spared = run("cat", true);
    for text in ["unwanted", ""] {
        spared.shell.write(text, true, || true).unwrap_err();
    }
    spared.shell.write("wanted", true, never).unwrap();
    assert!(spared.status().success());
    assert_eq!(spared.shell.output(), "wanted");

    // The end of a command closes its input too.
    let ended = run("true", true);
    ended.status();
    let deadline = Instant::now() + HANG;
    let input = ended.shell.input.as_ref().unwrap();
    while input.lock().unwrap().is_some() {
        assert!(Instant::now() < deadline, "test hung");
        thread::sleep(POLL);
    }

    let none = run("true", false).shell.write("", true, never).unwrap_err();
    assert_eq!(none.to_string(), "the command was started without stdin");
}
