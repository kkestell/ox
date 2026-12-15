//! Exercise holder management through the daemon socket and holder directories.

mod common;

use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};

use rustix::process::{Signal, kill_process};
use ur_hold::{Holder, Starter, Status};
use ur_protocol::{
    ChildExit, Hello, HelloReply, HolderInfo, HolderStatus, PROTOCOL, Paths, Request, RequestBody,
    ResponseBody, read_message, write_message,
};

use common::{
    Client, Daemon, KillHolders, assert_exit, assert_same_processes, change, find, pid, raw, roots,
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

fn exited(exit: ChildExit) -> HolderStatus {
    HolderStatus::Exited { exit }
}

#[test]
fn only_a_complete_read_removes_an_adopted_directory() {
    let (_dir, paths) = roots();
    let known = fixture(&paths, "fixture2", "v2");
    let future = fixture(&paths, "fixture3", "v2");
    fs::write(future.join("version"), "999\n").unwrap();
    let malformed = fixture(&paths, "fixture4", "v2");
    fs::write(malformed.join("exit"), "code three\n").unwrap();
    // This exit parses, but its end is before the first retained byte.
    let wrong_end = fixture(&paths, "fixture5", "v2");
    let old = fixture(&paths, "fixture6", "v1");
    fs::remove_file(wrong_end.join("out-0")).unwrap();
    fs::write(wrong_end.join("exit"), "code 3\nend 13\n").unwrap();
    let failed = paths.holders().join(".start-abcdefgh");
    fs::create_dir(&failed).unwrap();
    File::create(failed.join("lock")).unwrap();
    let mut daemon = Daemon::start(&paths);
    daemon.connect(&paths);
    let (mut watch, entries) = watch(&paths);
    let ids: Vec<_> = entries.iter().map(|e| e.id.as_str()).collect();
    assert_eq!(ids, ["fixture2", "fixture4", "fixture5"]);
    let mut ended: Vec<_> = entries
        .into_iter()
        .filter(|e| e.status != HolderStatus::Running)
        .collect();
    while ended.len() < 3 {
        ended.push(change(&mut watch));
    }
    ended.sort_by(|a, b| a.id.cmp(&b.id));
    let entry = |id: &str, status| HolderInfo {
        id: id.into(),
        pid: 4242,
        child: 4243,
        build: "fixture".into(),
        status,
    };
    assert_eq!(
        ended,
        [
            entry("fixture2", exited(ChildExit::Code(3))),
            entry("fixture4", HolderStatus::Lost),
            entry("fixture5", HolderStatus::Lost),
        ]
    );
    assert!(!known.exists());
    assert!(malformed.join("out-14").exists());
    assert!(wrong_end.join("out-14").exists());
    until("removing failed start", || (!failed.exists()).then_some(()));
    for (dir, version) in [(&future, "999\n"), (&old, "1\n")] {
        assert_eq!(fs::read_to_string(dir.join("version")).unwrap(), version);
        assert!(dir.join("out-14").exists());
    }
    let log = fs::read_to_string(paths.log()).unwrap();
    for id in ["fixture3", "fixture4", "fixture5", "fixture6"] {
        assert!(log.contains(&format!("holder {id}:")));
    }
    // KillHolders would signal the fixtures' recorded PIDs.
    for dir in [future, malformed, wrong_end, old] {
        fs::remove_dir_all(dir).unwrap();
    }
    let _guard = KillHolders(paths.holders());
    let mut client = Client::new(&paths);
    let live = start(&mut client, "3600000");
    assert_eq!(change(&mut watch).id, live.id);
    stop(&mut client, &live.id);
    assert_eq!(change(&mut watch).status, exited(ChildExit::Signal(15)));
}

#[test]
fn holder_published_after_urd_starts_is_adopted() {
    let (_dir, paths) = roots();
    let pending = fixture(&paths, ".start-fixture2", "v2");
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
    assert_eq!(change(&mut watch).status, exited(ChildExit::Code(3)));
}

struct KillChild(u32);

impl Drop for KillChild {
    fn drop(&mut self) {
        let _ = kill_process(pid(self.0), Signal::KILL);
    }
}

#[test]
fn killed_holder_is_reported_lost() {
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
    kill_process(pid(entry.pid), Signal::KILL).unwrap();
    let lost = change(&mut watch);
    assert_same_processes(&lost, &entry);
    assert_eq!(lost.status, HolderStatus::Lost);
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
    let entry = start(&mut client, "3600000");
    let (mut watch, _) = watch(&paths);
    stop(&mut client, &entry.id);
    assert_exit(&change(&mut watch), ChildExit::Signal(15));
    assert!(!paths.holders().join(&entry.id).exists());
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
    let survivor = start(&mut client, "3600000");
    let leaver = start(&mut client, "3600000");
    let (live, leaving) = (open(&survivor), open(&leaver));
    // Drive rotation with input, so the current segment won't rotate during the read.
    let echo = |byte| {
        let mut input = [byte; 64];
        input[63] = b'\n';
        live.input().unwrap().write_all(&input).unwrap();
    };
    echo(b'a');
    let oldest = paths.holders().join(&survivor.id).join("out-0");
    until("removing a drained segment", || {
        (!oldest.exists()).then_some(())
    });
    first.signal(Signal::TERM);
    assert_eq!(first.wait().code(), Some(0));
    assert!(fs::read_dir(paths.data()).unwrap().next().is_none());
    fs::write(paths.database(), SENTINEL).unwrap();
    leaving.input().unwrap().write_all(b"exit 3\n").unwrap();
    until("waiting for the exit without urd", || {
        matches!(leaving.status().unwrap(), Status::Exited(_)).then_some(())
    });
    let retained = live.first_retained().unwrap();
    assert_ne!(retained, 0);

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
    echo(b'b');
    let current = until("removing a segment retained across the restart", || {
        let first = live.first_retained().unwrap();
        (first > retained).then_some(first)
    });
    // Seven bytes from the first tick and two 69-byte echoes leave 17 in out-128.
    assert_eq!(current, 128);
    let mut tail = [0; 17];
    live.follow(current).unwrap().read_exact(&mut tail).unwrap();
    assert_eq!(&tail, b"bbbbbbbbbbbbbbbb\n");

    live.input().unwrap().write_all(b"exit 7\n").unwrap();
    let entry = change(&mut watch);
    assert_same_processes(&entry, &survivor);
    assert_exit(&entry, ChildExit::Code(7));
    assert!(fs::read_dir(paths.holders()).unwrap().next().is_none());
    let data: Vec<_> = fs::read_dir(paths.data())
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect();
    assert_eq!(data, [paths.database()]);
    assert_eq!(fs::read(paths.database()).unwrap(), SENTINEL);
}

const SENTINEL: &[u8] = b"not a database\n";

/// Writes `list_clients` requests without reading replies until the socket is full.
fn stall(paths: &Paths) -> UnixStream {
    let mut reader = raw(paths);
    let hello = Hello {
        protocol: PROTOCOL,
        name: "stalled".into(),
        build: "dev".into(),
        pid: std::process::id(),
    };
    write_message(reader.get_ref(), &hello).unwrap();
    let Some(HelloReply::Welcome(_)) = read_message(&mut reader).unwrap() else {
        panic!("handshake refused")
    };
    let stream = reader.into_inner();
    stream.set_nonblocking(true).unwrap();
    let mut line = Vec::new();
    write_message(
        &mut line,
        &Request {
            id: 1,
            body: RequestBody::ListClients,
        },
    )
    .unwrap();
    // Blocked means no byte accepted since the previous probe. Resume a
    // partly written line, so the daemon never sees a malformed request.
    let (mut sent, mut progressed) = (0, false);
    until("filling the stalled client's socket", || {
        loop {
            match (&stream).write(&line[sent..]) {
                Ok(n) => {
                    sent = (sent + n) % line.len();
                    progressed = true;
                }
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                    return (!std::mem::replace(&mut progressed, false)).then_some(());
                }
                Err(e) => panic!("writing to urd: {e}"),
            }
        }
    });
    stream
}

#[test]
fn stalled_client_does_not_block_others() {
    let (_dir, paths) = roots();
    let _guard = KillHolders(paths.holders());
    let mut daemon = Daemon::start(&paths);
    daemon.connect(&paths);
    let (mut watch, _) = watch(&paths);
    let _stalled = stall(&paths);
    let mut client = Client::new(&paths);
    client.send(4, RequestBody::ListClients);
    let ResponseBody::Clients { clients } = client.reply(4) else {
        panic!("expected clients")
    };
    // Still connected, so its replies are still pending.
    assert!(clients.iter().any(|c| c.name == "stalled"), "{clients:?}");
    let entry = start(&mut client, "3600000");
    assert_eq!(change(&mut watch).id, entry.id);
    stop(&mut client, &entry.id);
    let stopped = change(&mut watch);
    assert_same_processes(&stopped, &entry);
    assert_exit(&stopped, ChildExit::Signal(15));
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
