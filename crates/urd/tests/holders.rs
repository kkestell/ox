//! Exercise holder management through the daemon socket, holder directories and SQLite.

mod common;

use std::fs::{self, File};
use std::io::{Read, Write};
use std::os::unix::process::ExitStatusExt;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use rusqlite::Connection;
use rustix::io::Errno;
use rustix::process::{Signal, kill_process, test_kill_process};
use ur_hold::{Holder, Status};
use ur_protocol::{
    ChildExit, ExitRecord, HolderInfo, HolderStatus, Paths, RequestBody, ResponseBody,
};

use common::{Client, Daemon, HANG, KillHolders, URD, pid, roots, until, until_within};

fn watch(paths: &Paths) -> (Client, Vec<HolderInfo>) {
    let mut client = Client::new(paths);
    client.send(1, RequestBody::WatchHolders);
    let ResponseBody::Holders { holders } = client.reply(1) else {
        panic!("expected holders")
    };
    (client, holders)
}

fn change(watch: &mut Client) -> HolderInfo {
    let ResponseBody::Holder { holder } = watch.reply(1) else {
        panic!("expected holder change")
    };
    holder
}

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

struct Random(u64);

impl Random {
    fn new() -> Self {
        let mut bytes = [0; 8];
        File::open("/dev/urandom")
            .unwrap()
            .read_exact(&mut bytes)
            .unwrap();
        let seed = u64::from_le_bytes(bytes);
        eprintln!("restart seed: {seed}");
        Self(seed)
    }

    fn below(&mut self, n: u64) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1);
        (self.0 >> 32) % n
    }

    fn restarts(&mut self) -> [Signal; 20] {
        let mut signals = [Signal::TERM; 20];
        signals[10..].fill(Signal::KILL);
        for i in (1..20).rev() {
            signals.swap(i, usize::try_from(self.below(i as u64 + 1)).unwrap());
        }
        signals
    }
}

const FROM: usize = 3;

struct Tracked {
    info: HolderInfo,
    ended: bool,
    before: u64,
    received: Vec<u8>,
}

impl Tracked {
    fn position(&self) -> u64 {
        (FROM + self.received.len()) as u64
    }

    fn open(&self, paths: &Paths) -> Holder {
        Holder::open(&paths.holders(), &self.info.id.parse().unwrap()).unwrap()
    }

    fn advance(&self, paths: &Paths, daemon: &Daemon, hang: Duration) {
        let id = &self.info.id;
        let what = format!(
            "holder {id} stored nothing after urd {} started",
            daemon.pid()
        );
        until_within(hang, &what, || {
            (stored(&db(paths), id) > self.before).then_some(())
        });
    }
}

fn catch_up(client: &mut Client, tracked: &mut [Tracked; 3], targets: [u64; 3]) {
    let deadline = Instant::now() + HANG;
    while tracked
        .iter()
        .zip(targets)
        .any(|(t, end)| t.position() < end)
    {
        assert!(
            Instant::now() < deadline,
            "test hung: catching up subscriber"
        );
        let response = client.receive();
        let ResponseBody::Output { offset, data } = response.body else {
            panic!("expected output: {response:?}")
        };
        let t = &mut tracked[usize::try_from(response.id).unwrap()];
        assert_eq!(
            offset,
            t.position(),
            "noncontiguous subscription for {}",
            t.info.id
        );
        assert!(!data.is_empty() && data.len() <= 64 * 1024);
        t.received.extend(data);
    }
}

// Reconnect at the next byte actually received, never at the daemon's stored offset.
fn checkpoint(
    paths: &Paths,
    daemon: &mut Daemon,
    tracked: &mut [Tracked; 3],
    hang: Duration,
) -> Client {
    daemon.connect(paths);
    for t in tracked.iter().filter(|t| !t.ended) {
        t.advance(paths, daemon, hang);
    }
    // The SQLite transaction commits just before the in-memory list advances.
    let (mut watch, entries) = until("publishing committed offsets", || {
        let (client, entries) = watch(paths);
        tracked
            .iter()
            .zip(&entries)
            .all(|(t, e)| t.ended || e.stored > t.before)
            .then_some((client, entries))
    });
    assert_eq!(watch.welcome.pid, daemon.pid());
    assert_eq!(entries.len(), 3);
    let mut subscriber = Client::new(paths);
    let mut targets = [0; 3];
    for (i, (t, mut entry)) in tracked.iter().zip(entries).enumerate() {
        assert_eq!(entry.id, t.info.id);
        assert_eq!((entry.pid, entry.child), (t.info.pid, t.info.child));
        if t.ended {
            if entry.status == HolderStatus::Running {
                entry = change(&mut watch);
                assert_eq!(entry.id, t.info.id);
            }
            assert!(matches!(entry.status, HolderStatus::Exited { .. }));
        } else {
            assert_eq!(entry.status, HolderStatus::Running);
            test_kill_process(pid(entry.pid)).unwrap();
            test_kill_process(pid(entry.child)).unwrap();
        }
        subscribe(&subscriber, i as u64, &entry.id, t.position());
        targets[i] = entry.stored;
    }
    catch_up(&mut subscriber, tracked, targets);
    subscriber
}

fn outage(paths: &Paths, restart: usize, tracked: &mut [Tracked; 3], marker: &str) {
    if restart == 6 {
        let b = tracked[1].open(paths);
        b.input().unwrap().write_all(b"exit 7\n").unwrap();
        until("waiting for B to exit", || {
            matches!(b.status().unwrap(), Status::Exited(_)).then_some(())
        });
        tracked[1].ended = true;
    }
    if restart == 12 {
        let c = tracked[2].open(paths);
        let offset = stored(&db(paths), &tracked[2].info.id);
        writeln!(c.input().unwrap(), "{marker}").unwrap();
        let expected = format!("echo {marker}\n");
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            let mut follower = c.follow(offset).unwrap();
            let mut bytes = Vec::new();
            let mut buf = [0; 1024];
            while !bytes
                .windows(expected.len())
                .any(|w| w == expected.as_bytes())
            {
                let n = follower.read(&mut buf).unwrap();
                assert_ne!(n, 0);
                bytes.extend_from_slice(&buf[..n]);
            }
            tx.send(follower.position()).unwrap();
        });
        tracked[2].before = rx
            .recv_timeout(HANG)
            .expect("test hung or failed following C during outage");
    }
}

fn segments(paths: &Paths, id: &str) {
    until("removing stored segments", || {
        let end = stored(&db(paths), id);
        let mut starts: Vec<u64> = fs::read_dir(paths.holders().join(id))
            .unwrap()
            .filter_map(|e| {
                let name = e.unwrap().file_name();
                name.to_str()?.strip_prefix("out-")?.parse().ok()
            })
            .collect();
        starts.sort_unstable();
        (!starts.is_empty() && starts.iter().skip(1).all(|&s| s > end)).then_some(())
    });
}

fn verify(paths: &Paths, tracked: &[Tracked; 3], d: &HolderInfo, marker: &str) {
    let mut db = db(paths);
    let tx = db.transaction().unwrap();
    let [a, b, c] = tracked;
    for t in tracked {
        let bytes = output(&tx, &t.info.id);
        assert_eq!(t.received, &bytes[FROM..FROM + t.received.len()]);
        if t.ended {
            assert_eq!(t.position(), bytes.len() as u64);
            assert!(!paths.holders().join(&t.info.id).exists());
        }
        check_ticks(&bytes);
    }
    check_status(&tx, &a.info.id, "exited", None, Some(libc::SIGTERM));
    assert!(output(&tx, &a.info.id).ends_with(b"\n"));
    for raw in [a.info.child, a.info.pid] {
        until("reaping stopped holder and child", || {
            (test_kill_process(pid(raw)) == Err(Errno::SRCH)).then_some(())
        });
    }
    check_status(&tx, &b.info.id, "exited", Some(7), None);
    assert!(output(&tx, &b.info.id).ends_with(b"echo exit 7\n"));
    check_status(&tx, &c.info.id, "running", None, None);
    let text = String::from_utf8(output(&tx, &c.info.id)).unwrap();
    assert_eq!(text.matches(&format!("echo {marker}\n")).count(), 1);
    check_status(&tx, &d.id, "running", None, None);
    check_ticks(&output(&tx, &d.id));
    let build: String = tx
        .query_row("SELECT build FROM holders WHERE id = ?", [&d.id], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(d.build, build);
    drop(tx);
    segments(paths, &c.info.id);
    segments(paths, &d.id);
}

fn check_ticks(bytes: &[u8]) {
    let text = std::str::from_utf8(bytes).unwrap();
    let mut expected = 1;
    for line in text
        .split_inclusive('\n')
        .filter(|line| line.ends_with('\n') && !line.starts_with("echo "))
    {
        assert_eq!(line, format!("tick {expected}\n"));
        expected += 1;
    }
    assert!(expected > 1, "no complete ticks");
}

fn scenario(urd: &Path, hang: Duration) {
    let (_dir, paths) = roots();
    let _guard = KillHolders(paths.holders());
    let mut random = Random::new();
    let marker = format!("marker-{}", random.0);
    let spawn = || Daemon::start_with(urd, &paths, &["--segment-size", "64"]);
    let mut daemon = spawn();
    daemon.connect(&paths);
    let (mut watch_start, entries) = watch(&paths);
    assert_eq!(entries, []);
    let mut control = Client::new(&paths);
    let mut tracked = std::array::from_fn(|_| {
        let info = start(&mut control, "10");
        assert_eq!(change(&mut watch_start).id, info.id);
        Tracked {
            info,
            ended: false,
            before: 0,
            received: Vec::new(),
        }
    });
    let mut subscriber = checkpoint(&paths, &mut daemon, &mut tracked, HANG);
    // Require new bytes on the same three subscriptions, not only replay.
    let live = tracked.each_ref().map(|t| t.position() + 1);
    catch_up(&mut subscriber, &mut tracked, live);
    let mut terms = 0;
    for (i, signal) in random.restarts().into_iter().enumerate() {
        let previous = daemon.pid();
        if signal == Signal::TERM {
            terms += 1;
            if i > 0 {
                subscriber = checkpoint(&paths, &mut daemon, &mut tracked, hang);
            }
            if terms == 4 {
                let (mut changes, _) = watch(&paths);
                stop(&mut Client::new(&paths), &tracked[0].info.id);
                let entry = change(&mut changes);
                assert_eq!(entry.id, tracked[0].info.id);
                assert_eq!(
                    entry.status,
                    exited(ChildExit::Signal(libc::SIGTERM), entry.stored)
                );
                tracked[0].ended = true;
                catch_up(&mut subscriber, &mut tracked, [entry.stored, 0, 0]);
            }
            daemon.signal(signal);
            assert_eq!(daemon.wait().code(), Some(0));
            assert!(!paths.data().join("ur.db-wal").exists());
        } else {
            let delay = if random.below(2) == 0 {
                random.below(201)
            } else {
                daemon.connect(&paths);
                random.below(51)
            };
            thread::sleep(Duration::from_millis(delay));
            daemon.signal(signal);
            assert_eq!(daemon.wait().signal(), Some(libc::SIGKILL));
        }
        {
            let db = db(&paths);
            for t in &mut tracked {
                t.before = t.before.max(stored(&db, &t.info.id));
            }
        }
        outage(&paths, i + 1, &mut tracked, &marker);
        daemon = spawn();
        assert_ne!(daemon.pid(), previous);
    }
    let before = tracked[2].position();
    let _subscriber = checkpoint(&paths, &mut daemon, &mut tracked, hang);
    assert!(tracked[2].position() > before);
    let mut client = Client::new(&paths);
    let d = start(&mut client, "10");
    assert_eq!(d.build, client.welcome.build);
    assert_eq!(
        fs::read_to_string(paths.holders().join(&d.id).join("build")).unwrap(),
        format!("{}\n", d.build)
    );
    until("waiting for D's first tick", || {
        (stored(&db(&paths), &d.id) >= 7).then_some(())
    });
    verify(&paths, &tracked, &d, &marker);
}

#[test]
fn holders_survive_twenty_restarts() {
    scenario(Path::new(URD), HANG);
}

#[test]
#[ignore = "needs make test-skip-adoption"]
fn restarts_hang_without_adoption() {
    let urd = PathBuf::from(std::env::var_os("UR_SKIP_ADOPTION_URD").unwrap());
    let panic = std::panic::catch_unwind(|| scenario(&urd, Duration::from_secs(10))).unwrap_err();
    let message = panic.downcast_ref::<String>().expect("unexpected panic");
    assert!(
        message.starts_with("test hung: holder ") && message.ends_with(" started"),
        "{message}"
    );
}
