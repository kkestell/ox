//! Live upgrade gate. Only run explicitly, on a Mac with no active user holders.

#![cfg(target_os = "macos")]

#[path = "../../urd/tests/common/mod.rs"]
mod common;
#[path = "upgrade/install.rs"]
mod install;

use std::ffi::OsStr;
use std::io::Write;
use std::panic::{UnwindSafe, catch_unwind, resume_unwind};

use rustix::io::Errno;
use rustix::process::{getpgid, test_kill_process};
use ur_hold::{Holder, Status};
use ur_protocol::{ChildExit, HolderInfo, HolderStatus, Paths, RequestBody, ResponseBody};

use common::{
    Client, KillHolders, assert_exit, assert_same_processes, change, find, pid, until, watch,
};
use install::{Fixture, Installation, assert_mapped};

#[derive(Clone, Copy)]
enum Seed {
    Ordinary,
    WithoutSetsid,
}

fn gone(raw: u32) -> bool {
    match test_kill_process(pid(raw)) {
        Ok(()) => false,
        Err(Errno::SRCH) => true,
        Err(e) => panic!("checking pid {raw}: {e}"),
    }
}

fn assert_running(paths: &Paths, row: &HolderInfo, original: &HolderInfo) -> Holder {
    assert_same_processes(row, original);
    assert_eq!(row.status, HolderStatus::Running);
    let holder = Holder::open(&paths.holders(), &row.id.parse().unwrap()).unwrap();
    assert_eq!(holder.pid(), row.pid);
    assert_eq!(holder.child(), row.child);
    assert_eq!(holder.build(), row.build);
    assert_eq!(holder.status().unwrap(), Status::Running);
    assert!(!gone(row.pid) && !gone(row.child), "dead pair: {row:?}");
    holder
}

fn start_ticker(paths: &Paths, build: &Installation, watcher: &mut Client) -> HolderInfo {
    let mut client = Client::new(paths);
    assert_eq!(client.welcome, build.urd);
    client.send(
        1,
        RequestBody::StartHolder {
            args: vec!["--interval".into(), "100".into()],
        },
    );
    let ResponseBody::Started { holder } = client.reply(1) else {
        panic!("expected Started");
    };
    assert_eq!(holder.build, build.urd.build);
    assert_running(paths, &change(watcher), &holder);
    assert_mapped(holder.pid, "ur-hold");
    assert_mapped(holder.child, "ur-ticker");
    println!("started {holder:?}");
    holder
}

fn assert_ended(paths: &Paths, row: &HolderInfo, original: &HolderInfo, exit: ChildExit) {
    assert_same_processes(row, original);
    assert_exit(row, exit);
    until("waiting for an ended holder and child to exit", || {
        (gone(row.pid) && gone(row.child)).then_some(())
    });
    assert!(!paths.holders().join(&row.id).try_exists().unwrap());
    println!("ended {row:?}");
}

fn stop_ticker(paths: &Paths, watcher: &mut Client, original: &HolderInfo) {
    let mut client = Client::new(paths);
    assert_eq!(client.welcome, watcher.welcome);
    client.send(
        1,
        RequestBody::StopHolder {
            holder: original.id.clone(),
        },
    );
    assert_eq!(client.reply(1), ResponseBody::Stopping);
    assert_ended(paths, &change(watcher), original, ChildExit::Signal(15));
}

fn handoff(fixture: &Fixture, seed_kind: Seed) {
    let paths = &fixture.paths;
    let faulty = matches!(seed_kind, Seed::WithoutSetsid);
    let seed = fixture.first_install(faulty.then_some(OsStr::new("--cfg ur_skip_setsid")));
    let (mut watcher, rows) = watch(paths);
    assert_eq!(watcher.welcome, seed.urd);
    assert_eq!(rows, []);
    let originals = [(); 2].map(|()| start_ticker(paths, &seed, &mut watcher));
    let processes = originals.each_ref().map(|o| [o.pid, o.child]);
    if faulty {
        let daemon_group = getpgid(Some(pid(seed.urd.pid))).unwrap();
        for &raw in processes.iter().flatten() {
            assert_eq!(
                getpgid(Some(pid(raw))).unwrap(),
                daemon_group,
                "faulty seed process {raw} left the daemon's group"
            );
        }
    }
    seed.recheck(paths);

    let next = fixture.upgrade(&seed);
    assert_ne!(next.urd.build, seed.urd.build, "reused release ID");
    if faulty {
        // Allow launchd to finish ending the group. Prove loss before writing
        // input or letting fallback cleanup kill any surviving process.
        until(
            "waiting for the upgrade to end the faulty seed's holders and children",
            || {
                processes
                    .iter()
                    .flatten()
                    .all(|&raw| gone(raw))
                    .then_some(())
            },
        );
        return;
    }
    assert!(
        processes.iter().flatten().all(|&raw| !gone(raw)),
        "the upgrade ended an original holder or child: {originals:?}"
    );
    let (mut watcher, rows) = watch(paths);
    assert_eq!(watcher.welcome, next.urd);
    assert_eq!(rows.len(), 2, "{rows:?}");
    let [probed, stopped] = &originals;
    let holder = assert_running(paths, find(&rows, &probed.id), probed);
    assert_running(paths, find(&rows, &stopped.id), stopped);
    holder.input().unwrap().write_all(b"exit 7\n").unwrap();
    assert_ended(paths, &change(&mut watcher), probed, ChildExit::Code(7));
    stop_ticker(paths, &mut watcher, stopped);

    let fresh = start_ticker(paths, &next, &mut watcher);
    stop_ticker(paths, &mut watcher, &fresh);
    assert!(paths.holders().read_dir().unwrap().next().is_none());
    next.recheck(paths);
}

fn run(scenario: impl FnOnce(&Fixture) + UnwindSafe) {
    let fixture = Fixture::prepare();
    let result = catch_unwind(|| {
        let _fallback = KillHolders(fixture.paths.holders());
        scenario(&fixture);
    });
    if result.is_err() {
        // A failed launchctl probe must not preempt restoration.
        let _ = catch_unwind(Fixture::diagnose);
    }
    if let Err(error) = catch_unwind(|| fixture.restore()) {
        fixture.retain();
        resume_unwind(error);
    }
    result.unwrap_or_else(|error| resume_unwind(error));
}

#[test]
#[ignore = "replaces the installed Ur.app and login agent; run make test-upgrade"]
fn installed_upgrade_keeps_running_holders() {
    run(|fixture| handoff(fixture, Seed::Ordinary));
}

#[test]
#[ignore = "replaces the installed Ur.app and login agent; run make test-upgrade"]
fn launchd_restarts_a_killed_urd() {
    run(|fixture| fixture.relaunch(&fixture.first_install(None)));
}

#[test]
#[ignore = "installs a deliberately broken seed; run make test-skip-setsid"]
fn upgrade_detects_holders_without_setsid() {
    run(|fixture| handoff(fixture, Seed::WithoutSetsid));
}
