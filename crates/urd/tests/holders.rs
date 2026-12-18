//! Exercise holder adoption through the daemon and holder directories.

mod common;

use std::fs::{self, File};
use std::io::BufRead;
use std::path::{Path, PathBuf};

use rustix::process::Signal;
use ur_hold::Starter;
use ur_protocol::{Connection, Paths, Request, RequestBody};

use common::{Client, Daemon, HANG, KillHolders, roots, until, urd};

fn fixture(paths: &Paths, name: &str, format: &str) -> PathBuf {
    let dir = paths.holders().join(name);
    fs::create_dir_all(&dir).unwrap();
    let src = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../ur-hold/tests/fixtures")
        .join(format)
        .join("fixture2");
    for entry in fs::read_dir(src).unwrap() {
        let entry = entry.unwrap();
        fs::copy(entry.path(), dir.join(entry.file_name())).unwrap();
    }
    dir
}

#[test]
fn adoption_removes_only_holders_it_can_verify() {
    let (_dir, paths) = roots();
    let known = fixture(&paths, "fixture2", "v3");
    let future = fixture(&paths, "fixture3", "v3");
    fs::write(future.join("version"), "999\n").unwrap();
    let malformed = fixture(&paths, "fixture4", "v3");
    fs::write(malformed.join("exit"), "code three\n").unwrap();
    // This exit parses, but its end is before the first retained byte.
    let wrong_end = fixture(&paths, "fixture5", "v3");
    let old = fixture(&paths, "fixture6", "v1");
    fs::remove_file(wrong_end.join("out-0")).unwrap();
    fs::write(wrong_end.join("exit"), "code 3\nend 13\n").unwrap();
    let short_end = fixture(&paths, "fixture7", "v3");
    fs::write(short_end.join("exit"), "code 3\nend 20\n").unwrap();
    // The holder released its lock without recording an exit.
    let lost = fixture(&paths, "fixturea", "v3");
    fs::remove_file(lost.join("exit")).unwrap();
    let failed = paths.holders().join(".start-abcdefgh");
    fs::create_dir(&failed).unwrap();
    File::create(failed.join("lock")).unwrap();
    let mut daemon = Daemon::start(&paths);
    daemon.connect(&paths);
    until(
        "removing the verified and lost holders and failed start",
        || (!known.exists() && !lost.exists() && !failed.exists()).then_some(()),
    );
    until("logging each holder it cannot verify", || {
        let log = fs::read_to_string(paths.log()).unwrap();
        ["fixture3", "fixture4", "fixture5", "fixture6", "fixture7"]
            .iter()
            .all(|id| log.contains(&format!("holder {id}:")))
            .then_some(())
    });
    for dir in [&malformed, &wrong_end] {
        assert!(dir.join("out-14").exists());
    }
    assert_eq!(short_end.join("out-14").metadata().unwrap().len(), 12);
    for (dir, version) in [(&future, "999\n"), (&old, "1\n")] {
        assert_eq!(fs::read_to_string(dir.join("version")).unwrap(), version);
        assert!(dir.join("out-14").exists());
    }
}

#[test]
fn incompatible_database_is_refused_without_changes() {
    let (_dir, paths) = roots();
    fs::create_dir_all(paths.data()).unwrap();
    let path = paths.database();
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch("CREATE TABLE holders(id TEXT); PRAGMA user_version=1;")
        .unwrap();
    drop(db);
    let original = fs::read(&path).unwrap();
    let mut daemon = Daemon::start(&paths);
    assert_eq!(daemon.wait().code(), Some(1));
    assert!(
        fs::read_to_string(paths.log())
            .unwrap()
            .contains("unsupported ur.db version 1")
    );
    assert_eq!(fs::read(path).unwrap(), original);
}

#[test]
fn a_late_session_holder_is_stopped() {
    let (_dir, paths) = roots();
    let _guard = KillHolders(paths.holders());
    let mut first = Daemon::start(&paths);
    first.connect(&paths);
    first.signal(Signal::TERM);
    assert!(first.wait().success());
    let bin = urd().parent().unwrap();
    let holder = Starter::new(bin.join("ur-hold"), paths.holders(), "/bin/sleep")
        .arg("3600")
        .start()
        .unwrap();
    let id = holder.id().as_str();
    let db = rusqlite::Connection::open(paths.database()).unwrap();
    db.execute(
        "INSERT INTO sessions (directory, harness, holder, state) VALUES ('/tmp', 'pi', ?, '\"Starting\"')",
        [id],
    )
    .unwrap();
    let published = paths.holders().join(id);
    let pending = paths.holders().join(format!(".start-{id}"));
    fs::rename(&published, &pending).unwrap();
    let mut second = Daemon::start(&paths);
    second.connect(&paths);
    fs::rename(pending, &published).unwrap();
    until("stopping the late session holder", || {
        (!published.exists()).then_some(())
    });
    let state: String = db
        .query_row("SELECT state FROM sessions", [], |row| row.get(0))
        .unwrap();
    assert_eq!(state, r#"{"Stopped":"Interrupted"}"#);
}

#[test]
fn stalled_client_does_not_block_others() {
    let (_dir, paths) = roots();
    let mut daemon = Daemon::start(&paths);
    daemon.connect(&paths);
    let mut stalled =
        Connection::connect_with_timeout(paths.socket(), "stalled", &"x".repeat(900_000), HANG)
            .unwrap();
    stalled
        .send(&Request {
            id: 1,
            body: RequestBody::ListClients,
        })
        .unwrap();
    let (mut reader, _) = stalled.into_split().unwrap();
    reader.get_ref().set_read_timeout(Some(HANG)).unwrap();
    assert_ne!(reader.fill_buf().unwrap(), b"");
    let mut client = Client::new(&paths);
    let clients = client.list_clients();
    assert!(clients.iter().any(|c| c.name == "stalled"));
}
