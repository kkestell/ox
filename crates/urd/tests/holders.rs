//! Exercise holder management through the daemon socket, holder directories and SQLite.

mod common;

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use rustix::process::{Signal, kill_process};
use ur_hold::{Holder, Starter, Status};
use ur_protocol::{
    ChildExit, ExitRecord, HolderInfo, HolderStatus, Paths, RequestBody, ResponseBody,
};

use common::{
    Client, Daemon, KillHolders, assert_exit, assert_same_processes, change, find, pid, roots,
    until, urd, watch,
};

fn start(client: &mut Client, interval: &str) -> HolderInfo {
    client.send(
        2,
        RequestBody::StartHolder {
            args: vec!["--interval".into(), interval.into()],
        },
    );
    let reply = client.reply(2);
    let ResponseBody::Started { holder } = reply else {
        panic!("start failed: {reply:?}")
    };
    assert_eq!(holder.status, HolderStatus::Running);
    holder
}

fn stop(client: &mut Client, id: &str) {
    client.send(
        3,
        RequestBody::StopHolder {
            holder: id.to_owned(),
        },
    );
    assert_eq!(client.reply(3), ResponseBody::Stopping);
}

fn subscribe(client: &Client, request: u64, id: &str, offset: u64) {
    client.send(
        request,
        RequestBody::Subscribe {
            holder: id.to_owned(),
            offset,
        },
    );
}

fn db(paths: &Paths) -> Connection {
    Connection::open(paths.database()).unwrap()
}

fn stored(db: &Connection, id: &str) -> u64 {
    db.query_row("SELECT stored FROM holders WHERE id = ?", [id], |r| {
        r.get::<_, i64>(0)
    })
    .unwrap()
    .try_into()
    .unwrap()
}

fn output(db: &Connection, id: &str) -> Vec<u8> {
    let mut query = db
        .prepare("SELECT offset, bytes FROM output WHERE holder = ? ORDER BY offset")
        .unwrap();
    let mut rows = query.query([id]).unwrap();
    let mut bytes = Vec::new();
    while let Some(row) = rows.next().unwrap() {
        assert_eq!(
            usize::try_from(row.get::<_, i64>(0).unwrap()).unwrap(),
            bytes.len(),
            "gap or repeat for {id}"
        );
        bytes.extend(row.get::<_, Vec<u8>>(1).unwrap());
    }
    assert_eq!(bytes.len() as u64, stored(db, id));
    bytes
}

fn check_status(db: &Connection, id: &str, status: &str, code: Option<i32>, signal: Option<i32>) {
    let row: (String, Option<i32>, Option<i32>) = db
        .query_row(
            "SELECT status, exit_code, exit_signal FROM holders WHERE id = ?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(row, (status.to_owned(), code, signal));
}

fn fixture(paths: &Paths, name: &str) -> PathBuf {
    let dir = paths.holders().join(name);
    fs::create_dir_all(&dir).unwrap();
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("../ur-hold/tests/fixtures/v1/fixture2");
    for entry in fs::read_dir(src).unwrap() {
        let entry = entry.unwrap();
        fs::copy(entry.path(), dir.join(entry.file_name())).unwrap();
    }
    dir
}

fn exited(exit: ChildExit, end: u64) -> HolderStatus {
    HolderStatus::Exited {
        exit: ExitRecord { exit, end },
    }
}

#[test]
fn fixture_holder_is_adopted_as_exited() {
    let (_dir, paths) = roots();
    let known = fixture(&paths, "fixture2");
    let future = fixture(&paths, "fixture3");
    fs::write(future.join("version"), "2\n").unwrap();
    let failed = paths.holders().join(".start-abcdefgh");
    fs::create_dir(&failed).unwrap();
    File::create(failed.join("lock")).unwrap();
    let mut daemon = Daemon::start(&paths);
    daemon.connect(&paths);
    let (mut watch, entries) = watch(&paths);
    assert_eq!(entries.len(), 1);
    let mut entry = entries.into_iter().next().unwrap();
    if entry.status == HolderStatus::Running {
        entry = change(&mut watch);
    }
    assert_eq!(
        entry,
        HolderInfo {
            id: "fixture2".into(),
            pid: 4242,
            child: 4243,
            build: "fixture".into(),
            stored: 26,
            status: exited(ChildExit::Code(3), 26)
        }
    );
    assert_eq!(
        output(&db(&paths), "fixture2"),
        b"tick 1\ntick 2\necho exit 3\n"
    );
    assert!(!known.exists());
    until("removing failed start", || (!failed.exists()).then_some(()));
    assert_eq!(fs::read(future.join("version")).unwrap(), b"2\n");
    assert!(future.join("out-14").exists());
    assert!(
        fs::read_to_string(paths.log())
            .unwrap()
            .contains("holder fixture3:")
    );
}

#[test]
fn holder_published_after_urd_starts_is_adopted() {
    let (_dir, paths) = roots();
    let pending = fixture(&paths, ".start-fixture2");
    let lock = File::open(pending.join("lock")).unwrap();
    lock.lock().unwrap();
    let mut daemon = Daemon::start(&paths);
    daemon.connect(&paths);
    let (mut watch, entries) = watch(&paths);
    assert_eq!(entries, []);
    fs::rename(pending, paths.holders().join("fixture2")).unwrap();
    let entry = change(&mut watch);
    assert_eq!(entry.id, "fixture2");
    assert_eq!(entry.status, HolderStatus::Running);
    drop(lock);
    assert_eq!(change(&mut watch).status, exited(ChildExit::Code(3), 26));
}

#[test]
fn startup_reconciles_missing_and_already_stored_directories() {
    let (_dir, paths) = roots();
    fixture(&paths, "fixture2");
    let mut daemon = Daemon::start(&paths);
    daemon.connect(&paths);
    until("storing exit", || {
        (fs::read_dir(paths.holders()).unwrap().next().is_none()).then_some(())
    });
    daemon.signal(Signal::TERM);
    assert_eq!(daemon.wait().code(), Some(0));

    // The exit committed but deletion did not, and a different running row
    // lost its directory entirely.
    let leftover = fixture(&paths, "fixture2");
    db(&paths)
        .execute(
            "INSERT INTO holders (id, pid, child, build, status)
                        VALUES ('abcdefgh', 123, 124, 'old', 'running')",
            [],
        )
        .unwrap();
    let mut daemon = Daemon::start(&paths);
    daemon.connect(&paths);
    let (_, entries) = watch(&paths);
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].status, exited(ChildExit::Code(3), 26));
    assert_eq!(entries[1].status, HolderStatus::Lost);
    assert!(!leftover.exists());
    check_status(&db(&paths), "abcdefgh", "lost", None, None);
}

struct KillChild(u32);

impl Drop for KillChild {
    fn drop(&mut self) {
        let _ = kill_process(pid(self.0), Signal::KILL);
    }
}

#[test]
fn killed_holder_is_stored_as_lost() {
    let (_dir, paths) = roots();
    let _guard = KillHolders(paths.holders());
    let mut daemon = Daemon::start(&paths);
    daemon.connect(&paths);
    let (mut watch, _) = watch(&paths);
    let mut client = Client::new(&paths);
    let entry = start(&mut client, "3600000");
    // Once the lost directory is removed, KillHolders cannot find this PID.
    // The ticker can still be asleep if its EOF echo beat the pipe closing.
    let _child = KillChild(entry.child);
    assert_eq!(change(&mut watch).id, entry.id);
    subscribe(&client, 4, &entry.id, 0);
    assert_eq!(
        client.reply(4),
        ResponseBody::Output {
            offset: 0,
            data: b"tick 1\n".to_vec()
        }
    );
    kill_process(pid(entry.pid), Signal::KILL).unwrap();
    let lost = change(&mut watch);
    assert_eq!(lost.status, HolderStatus::Lost);
    assert_eq!(lost.stored, 7);
    check_status(&db(&paths), &entry.id, "lost", None, None);
    assert!(!paths.holders().join(entry.id).exists());
}

#[test]
fn requests_for_a_missing_holder_get_an_error() {
    let (_dir, paths) = roots();
    let _guard = KillHolders(paths.holders());
    let mut daemon = Daemon::start(&paths);
    daemon.connect(&paths);
    let mut client = Client::new(&paths);
    client.send(
        5,
        RequestBody::StopHolder {
            holder: "aaaaaaaa".into(),
        },
    );
    assert!(matches!(client.reply(5), ResponseBody::Error { .. }));
    subscribe(&client, 6, "aaaaaaaa", 0);
    assert!(matches!(client.reply(6), ResponseBody::Error { .. }));
    let entry = start(&mut client, "3600000");
    subscribe(&client, 7, &entry.id, 100);
    assert!(matches!(client.reply(7), ResponseBody::Error { .. }));
    let (mut watch, _) = watch(&paths);
    stop(&mut client, &entry.id);
    assert!(matches!(
        change(&mut watch).status,
        HolderStatus::Exited { .. }
    ));
    client.send(8, RequestBody::StopHolder { holder: entry.id });
    assert!(matches!(client.reply(8), ResponseBody::Error { .. }));
    client.send(9, RequestBody::ListClients);
    assert!(matches!(client.reply(9), ResponseBody::Clients { .. }));
}

#[test]
fn replacement_urd_adopts_a_live_and_an_exited_holder() {
    let (_dir, paths) = roots();
    let _guard = KillHolders(paths.holders());
    let spawn = || Daemon::start_with(urd(), &paths, &["--segment-size", "64"]);
    let open =
        |entry: &HolderInfo| Holder::open(&paths.holders(), &entry.id.parse().unwrap()).unwrap();
    let mut first = spawn();
    first.connect(&paths);
    let mut client = Client::new(&paths);
    let survivor = start(&mut client, "10");
    let leaver = start(&mut client, "10");
    let (live, leaving) = (open(&survivor), open(&leaver));
    let oldest = paths.holders().join(&survivor.id).join("out-0");
    until("removing a drained segment", || {
        (!oldest.exists()).then_some(())
    });
    first.signal(Signal::TERM);
    assert_eq!(first.wait().code(), Some(0));
    leaving.input().unwrap().write_all(b"exit 3\n").unwrap();
    until("waiting for the exit without urd", || {
        matches!(leaving.status().unwrap(), Status::Exited(_)).then_some(())
    });

    let mut second = spawn();
    second.connect(&paths);
    let (mut watch, entries) = watch(&paths);
    assert_eq!(watch.welcome.pid, second.pid());
    assert_eq!(entries.len(), 2);
    let entry = find(&entries, &survivor.id);
    assert_same_processes(entry, &survivor);
    assert_eq!(entry.status, HolderStatus::Running);
    let mut entry = find(&entries, &leaver.id).clone();
    assert_same_processes(&entry, &leaver);
    // The daemon lists an adopted holder before it has drained it.
    if entry.status == HolderStatus::Running {
        entry = change(&mut watch);
        assert_same_processes(&entry, &leaver);
    }
    assert_exit(&entry, ChildExit::Code(3));

    live.input().unwrap().write_all(b"exit 7\n").unwrap();
    let entry = change(&mut watch);
    assert_same_processes(&entry, &survivor);
    assert_exit(&entry, ChildExit::Code(7));
    assert!(fs::read_dir(paths.holders()).unwrap().next().is_none());
}

/// Whether a new `urd` lists a running ticker that no `urd` has recorded.
fn lists_a_ticker_it_did_not_start(urd: &Path) -> bool {
    let (_dir, paths) = roots();
    let _guard = KillHolders(paths.holders());
    let holder = Starter::new(
        urd.with_file_name("ur-hold"),
        paths.holders(),
        urd.with_file_name("ur-ticker"),
    )
    .args(["--interval", "3600000"])
    .start()
    .unwrap();
    let mut daemon = Daemon::start_with(urd, &paths, &[]);
    daemon.connect(&paths);
    let (watch, entries) = watch(&paths);
    assert_eq!(watch.welcome.pid, daemon.pid());
    // An absent row must not mean a dead ticker.
    assert_eq!(holder.status().unwrap(), Status::Running);
    let Some(entry) = entries.first() else {
        return false;
    };
    assert_eq!(entries.len(), 1);
    assert_eq!(
        (entry.id.as_str(), entry.pid, entry.child),
        (holder.id().as_str(), holder.pid(), holder.child())
    );
    assert_eq!(entry.status, HolderStatus::Running);
    true
}

#[test]
fn urd_lists_a_ticker_it_did_not_start() {
    assert!(lists_a_ticker_it_did_not_start(urd()));
}

#[test]
#[ignore = "needs make test-skip-adoption"]
fn only_urd_that_skips_adoption_omits_the_ticker() {
    let skipping = PathBuf::from(std::env::var_os("UR_SKIP_ADOPTION_URD").unwrap());
    assert!(lists_a_ticker_it_did_not_start(urd()));
    assert!(!lists_a_ticker_it_did_not_start(&skipping));
}
