//! Live upgrade gate. Only run explicitly, on a Mac with no active user holders.

#![cfg(target_os = "macos")]

#[path = "../../urd/tests/common/mod.rs"]
mod common;
#[path = "upgrade/install.rs"]
mod install;

use std::collections::HashSet;
use std::ffi::OsStr;
use std::io::Write;
use std::panic::{catch_unwind, resume_unwind};
use std::time::Instant;

use rustix::io::Errno;
use rustix::process::{Pid, getpgid, test_kill_process};
use ur_hold::{Holder, Status};
use ur_protocol::{
    ChildExit, HolderInfo, HolderStatus, Paths, Request, RequestBody, Response, ResponseBody,
    Welcome, read_message,
};

use common::{Client, HANG, KillHolders, change, pid, until, watch};
use install::{Fixture, Installation, assert_mapped};

struct Survivor {
    original: HolderInfo,
    group: Pid,
    child_group: Pid,
    checked: Vec<u8>,
}

#[derive(Debug)]
struct Disruption {
    replacement: usize,
    daemon_group: Pid,
    pairs: [(u32, u32, Pid, Pid); 3],
}

fn gone(raw: u32) -> bool {
    match test_kill_process(pid(raw)) {
        Ok(()) => false,
        Err(Errno::SRCH) => true,
        Err(e) => panic!("checking pid {raw}: {e}"),
    }
}

fn assert_identity(row: &HolderInfo, original: &HolderInfo) {
    assert_eq!(row.id, original.id);
    assert_eq!(row.pid, original.pid, "holder {} changed PID", row.id);
    assert_eq!(row.child, original.child, "ticker {} changed PID", row.id);
    assert_eq!(row.build, original.build, "holder {} changed build", row.id);
}

fn assert_running(paths: &Paths, row: &HolderInfo, original: &HolderInfo) -> Holder {
    assert_identity(row, original);
    assert_eq!(row.status, HolderStatus::Running);
    let holder = Holder::open(&paths.holders(), &row.id.parse().unwrap()).unwrap();
    assert_eq!(holder.pid(), row.pid);
    assert_eq!(holder.child(), row.child);
    assert_eq!(holder.build(), row.build);
    assert_eq!(holder.status().unwrap(), Status::Running);
    assert!(!gone(row.pid) && !gone(row.child), "dead pair: {row:?}");
    holder
}

fn start_ticker(paths: &Paths, build: &Installation) -> Survivor {
    let (mut watcher, before) = watch(paths);
    let mut client = Client::new(paths);
    assert_eq!(watcher.welcome, build.urd);
    assert_eq!(client.welcome, build.urd);
    client.send(
        1,
        RequestBody::StartHolder {
            args: vec!["--interval".into(), "100".into()],
        },
    );
    let ResponseBody::Started { holder: original } = client.reply(1) else {
        panic!("expected Started");
    };
    assert!(before.iter().all(|row| row.id != original.id));
    assert_eq!(original.build, build.urd.build);
    assert_eq!(original.status, HolderStatus::Running);
    assert_running(paths, &change(&mut watcher), &original);
    assert_mapped(original.pid, "ur-hold");
    assert_mapped(original.child, "ur-ticker");
    let group = getpgid(Some(pid(original.pid))).unwrap();
    let child_group = getpgid(Some(pid(original.child))).unwrap();
    println!("started {original:?}, groups {group}/{child_group}");
    Survivor {
        original,
        group,
        child_group,
        checked: Vec::new(),
    }
}

fn snapshot(paths: &Paths, urd: &Welcome) -> Vec<HolderInfo> {
    let (observer, rows) = watch(paths);
    assert_eq!(&observer.welcome, urd);
    rows
}

fn lookup(rows: &[HolderInfo], id: &str) -> HolderInfo {
    let mut matches = rows.iter().filter(|row| row.id == id);
    let row = matches
        .next()
        .unwrap_or_else(|| panic!("missing {id}: {rows:?}"));
    assert!(matches.next().is_none(), "duplicate {id}: {rows:?}");
    row.clone()
}

fn assert_survivors(paths: &Paths, build: &Installation, originals: &[Survivor; 3]) {
    let rows = snapshot(paths, &build.urd);
    assert_eq!(
        rows.iter()
            .filter(|row| row.status == HolderStatus::Running)
            .count(),
        originals.len(),
        "{rows:?}"
    );
    for survivor in originals {
        let row = lookup(&rows, &survivor.original.id);
        assert_running(paths, &row, &survivor.original);
    }
}

fn stop_ticker(paths: &Paths, urd: &Welcome, original: &HolderInfo) -> HolderInfo {
    let (mut watcher, rows) = watch(paths);
    let mut client = Client::new(paths);
    assert_eq!(&watcher.welcome, urd);
    assert_eq!(&client.welcome, urd);
    assert_running(paths, &lookup(&rows, &original.id), original);
    client.send(
        1,
        RequestBody::StopHolder {
            holder: original.id.clone(),
        },
    );
    assert_eq!(client.reply(1), ResponseBody::Stopping);
    let row = change(&mut watcher);
    assert_identity(&row, original);
    let HolderStatus::Exited { exit } = row.status else {
        panic!("expected exit: {row:?}");
    };
    assert_eq!(exit.exit, ChildExit::Signal(15));
    assert_eq!(exit.end, row.stored);
    until("waiting for stopped holder and child to exit", || {
        (gone(row.pid) && gone(row.child)).then_some(())
    });
    assert!(!paths.holders().join(&row.id).try_exists().unwrap());
    row
}

#[derive(Clone, Copy)]
enum Through<'a> {
    FirstTick,
    TickAfter(&'a str),
    End(u64),
}

// A subscription has no EOF reply. Stop at the specified line or committed byte end.
fn read_output(paths: &Paths, urd: &Welcome, id: &str, through: Through<'_>) -> Vec<u8> {
    let mut client = common::connect(paths, "replay").unwrap();
    assert_eq!(client.urd(), urd);
    client
        .send(&Request {
            id: 1,
            body: RequestBody::Subscribe {
                holder: id.into(),
                offset: 0,
            },
        })
        .unwrap();
    let (mut reader, _writer) = client.into_split().unwrap();
    let deadline = Instant::now() + HANG;
    let mut bytes = Vec::new();
    let mut line_start = 0;
    let mut echoed = false;
    loop {
        let hung = format!(
            "test hung: {id} waiting for output after {} at byte {}",
            urd.build,
            bytes.len()
        );
        let remaining = deadline
            .checked_duration_since(Instant::now())
            .expect(&hung);
        reader.get_ref().set_read_timeout(Some(remaining)).unwrap();
        let reply: Response = read_message(&mut reader)
            .expect(&hung)
            .expect("subscription closed");
        assert_eq!(reply.id, 1);
        let ResponseBody::Output { offset, data } = reply.body else {
            panic!("expected output: {reply:?}");
        };
        assert_eq!(offset, bytes.len() as u64, "noncontiguous output for {id}");
        assert!((1..=65536).contains(&data.len()));
        bytes.extend_from_slice(&data);
        match through {
            Through::End(end) => {
                assert!(bytes.len() as u64 <= end);
                if bytes.len() as u64 == end {
                    return bytes;
                }
            }
            Through::FirstTick if bytes.len() >= 7 => {
                bytes.truncate(7);
                return bytes;
            }
            Through::FirstTick => {}
            Through::TickAfter(echo) => {
                while let Some(n) = bytes[line_start..].iter().position(|&b| b == b'\n') {
                    let end = line_start + n + 1;
                    if echoed {
                        bytes.truncate(end);
                        return bytes;
                    }
                    echoed = &bytes[line_start..end] == echo.as_bytes();
                    line_start = end;
                }
            }
        }
    }
}

fn marker(id: &str, build: &str) -> String {
    format!("upgrade {id} {build}\n")
}

fn check_history(bytes: &[u8], id: &str, builds: &[Installation]) -> u64 {
    let mut expected = builds.iter();
    let mut number = 0;
    let mut need_tick = true;
    for line in str::from_utf8(bytes).unwrap().split_inclusive('\n') {
        if line.starts_with("tick ") {
            number += 1;
            assert_eq!(
                line,
                format!("tick {number}\n"),
                "{id}: out-of-sequence tick"
            );
            need_tick = false;
        } else {
            assert!(!need_tick, "{id}: expected tick before {line:?}");
            let build = &expected.next().expect("unexpected extra line").urd.build;
            assert_eq!(line, format!("echo {}", marker(id, build)));
            need_tick = true;
        }
    }
    assert!(
        !need_tick && expected.next().is_none(),
        "{id}: incomplete history"
    );
    number
}

fn checkpoint(paths: &Paths, builds: &[Installation], survivor: &mut Survivor) {
    let urd = &builds.last().unwrap().urd;
    let id = &survivor.original.id;
    let row = lookup(&snapshot(paths, urd), id);
    let holder = assert_running(paths, &row, &survivor.original);
    // A backlog from before the handshake cannot contain the next tick after this echo.
    let input = marker(id, &urd.build);
    holder.input().unwrap().write_all(input.as_bytes()).unwrap();
    let bytes = read_output(paths, urd, id, Through::TickAfter(&format!("echo {input}")));
    assert!(bytes.starts_with(&survivor.checked));
    let tick = check_history(&bytes, id, builds);
    let end = bytes.len() as u64;
    assert!(end > row.stored);
    assert!(lookup(&snapshot(paths, urd), id).stored >= end);
    println!("{id} {}: byte {end}, tick {tick}", urd.build);
    survivor.checked = bytes;
}

fn scenario(fixture: &Fixture, seed_flags: Option<&OsStr>) -> Result<(), Disruption> {
    let paths = &fixture.paths;
    let mut builds = vec![fixture.first_install(seed_flags)];
    let seed = &builds[0];
    assert_eq!(snapshot(paths, &seed.urd), []);
    let daemon_group = getpgid(Some(pid(seed.urd.pid))).unwrap();
    println!("seed urd group {daemon_group}");
    let mut originals: [Survivor; 3] = std::array::from_fn(|_| start_ticker(paths, seed));
    let mut ids = HashSet::new();
    let mut processes = HashSet::new();
    for survivor in &mut originals {
        assert!(ids.insert(survivor.original.id.clone()));
        assert!(processes.insert(survivor.original.pid));
        assert!(processes.insert(survivor.original.child));
        checkpoint(paths, &builds, survivor);
    }
    for replacement in 1..=3 {
        let previous = builds.last().unwrap();
        assert_survivors(paths, previous, &originals);
        previous.recheck(paths);
        let next = fixture.upgrade(previous);
        assert!(
            builds.iter().all(|b| b.urd.build != next.urd.build),
            "reused release ID {}",
            next.urd.build
        );
        if originals
            .iter()
            .any(|s| gone(s.original.pid) || gone(s.original.child))
        {
            return Err(Disruption {
                replacement,
                daemon_group,
                pairs: originals
                    .map(|s| (s.original.pid, s.original.child, s.group, s.child_group)),
            });
        }
        builds.push(next);
        let current = builds.last().unwrap();
        assert_survivors(paths, current, &originals);
        for survivor in &mut originals {
            checkpoint(paths, &builds, survivor);
        }
        let probe = start_ticker(paths, current).original;
        assert_eq!(
            read_output(paths, &current.urd, &probe.id, Through::FirstTick),
            b"tick 1\n"
        );
        stop_ticker(paths, &current.urd, &probe);
        current.recheck(paths);
    }
    let relaunched = fixture.relaunch(builds.last().unwrap());
    assert_survivors(paths, &relaunched, &originals);
    let urd = &relaunched.urd;
    for survivor in originals {
        let row = stop_ticker(paths, urd, &survivor.original);
        let bytes = read_output(paths, urd, &row.id, Through::End(row.stored));
        assert!(bytes.starts_with(&survivor.checked));
        check_history(&bytes, &row.id, &builds);
    }
    assert!(paths.holders().read_dir().unwrap().next().is_none());
    Ok(())
}

fn run(seed_flags: Option<&OsStr>) -> Result<(), Disruption> {
    let fixture = Fixture::prepare();
    let result = catch_unwind(|| {
        let _fallback = KillHolders(fixture.paths.holders());
        let result = scenario(&fixture, seed_flags);
        // Prove loss before fallback cleanup can cause it.
        if let Err(loss) = &result {
            until("waiting for all disrupted pairs to disappear", || {
                loss.pairs
                    .iter()
                    .all(|&(a, b, ..)| gone(a) && gone(b))
                    .then_some(())
            });
        }
        result
    });
    if result.is_err() {
        // A failed launchctl probe must not preempt restoration.
        let _ = catch_unwind(Fixture::diagnose);
    }
    if let Err(error) = catch_unwind(|| fixture.restore()) {
        fixture.retain();
        resume_unwind(error);
    }
    result.unwrap_or_else(|error| resume_unwind(error))
}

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
    for (a, b, group, child_group) in loss.pairs {
        assert_eq!(group, loss.daemon_group);
        assert_eq!(child_group, loss.daemon_group);
        assert!(gone(a) && gone(b));
    }
}
