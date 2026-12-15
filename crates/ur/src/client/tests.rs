//! Drive the production monitor against private, build-directory processes.

#[path = "../../../urd/tests/common/mod.rs"]
pub(super) mod common;
mod live;

use std::fs;
use std::io::{BufReader, Write};
use std::net::Shutdown;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::Path;
use std::sync::mpsc::{self, Receiver};
use std::thread;
use std::time::{Duration, Instant};

use gpui_kit::{
    AnyWindowHandle, App, AppContext, Entity, Role, TestAppContext, VisualTestContext, Window,
    component::{ActiveTheme, Theme, ThemeMode},
    px, size,
    test::{TestQueryExt, TestWindowExt},
};
use rustix::process::Signal;
use ur_hold::{Holder, Starter, Status};
use ur_protocol::{
    ChildExit, ClientInfo, Hello, HelloReply, HolderInfo, HolderStatus, PROTOCOL, Paths, Request,
    RequestBody, Response, ResponseBody, Welcome, read_message, write_message,
};

use super::{Client, Daemon as ConnectionState, RETRY, init, launch_notice, window};
use crate::{BUILD_ID, service};
use common::{
    Client as Observer, Daemon, HANG, KillHolders, assert_exit, change, find, roots, until, watch,
};

const RETRYING: &str = "Can’t connect to urd. Retrying.";

fn bin_dir() -> &'static Path {
    let dir = Path::new(env!("OUT_DIR"))
        .ancestors()
        .find(|dir| dir.ends_with("build"))
        .unwrap()
        .parent()
        .unwrap();
    for name in ["urd", "ur-hold", "ur-ticker"] {
        assert!(
            dir.join(name).is_file(),
            "missing {name}: run cargo build --workspace"
        );
    }
    dir
}

fn start(paths: &Paths) -> Daemon {
    let mut daemon = Daemon::start_with(&bin_dir().join("urd"), paths, &[]);
    daemon.connect(paths);
    daemon
}

fn shutdown(mut daemon: Daemon) {
    daemon.signal(Signal::TERM);
    assert_eq!(daemon.wait().code(), Some(0));
}

fn clients(paths: &Paths) -> Vec<ClientInfo> {
    let mut probe = Observer::new(paths);
    probe.send(1, RequestBody::ListClients);
    let ResponseBody::Clients { clients } = probe.reply(1) else {
        panic!("expected clients")
    };
    clients
        .into_iter()
        .filter(|client| client.name == "ur")
        .collect()
}

fn one_client(paths: &Paths, pid: u32) {
    assert_eq!(
        clients(paths),
        [ClientInfo {
            name: "ur".into(),
            build: BUILD_ID.into(),
            pid
        }]
    );
}

/// The row's process line.
fn describe(pid: u32, child: u32, build: &str) -> String {
    format!("PID {pid} · child {child} · {build}")
}

fn held(holder: &Holder) -> String {
    describe(holder.pid(), holder.child(), holder.build())
}

/// Two quiet tickers started before any `urd`.
fn controlled(paths: &Paths) -> (Holder, Holder) {
    let ticker = || {
        Starter::new(
            bin_dir().join("ur-hold"),
            paths.holders(),
            bin_dir().join("ur-ticker"),
        )
        .args(["--interval", "3600000"])
        .start()
        .unwrap()
    };
    (ticker(), ticker())
}

/// A's child exits with code 7 while no `urd` is running.
fn during_outage(a: &Holder) {
    a.input().unwrap().write_all(b"exit 7\n").unwrap();
    until("exit without urd", || {
        matches!(a.status().unwrap(), Status::Exited(_)).then_some(())
    });
}

/// Watches `daemon`: both original pairs, B running, and A running or, after
/// the outage, exited with code 7.
fn adopted(paths: &Paths, daemon: &Daemon, a: &Holder, b: &Holder, a_exited: bool) -> Observer {
    let (mut observer, holders) = watch(paths);
    assert_eq!(observer.welcome.pid, daemon.pid());
    assert_eq!(holders.len(), 2);
    for holder in [a, b] {
        let info = find(&holders, holder.id().as_str());
        assert_eq!((info.pid, info.child), (holder.pid(), holder.child()));
    }
    assert_eq!(
        find(&holders, b.id().as_str()).status,
        HolderStatus::Running
    );
    let mut entry = find(&holders, a.id().as_str()).clone();
    if a_exited {
        // The daemon lists an adopted holder before it has drained it.
        if entry.status == HolderStatus::Running {
            entry = change(&mut observer);
            assert_eq!(entry.id, a.id().as_str());
        }
        assert_exit(&entry, ChildExit::Code(7));
    } else {
        assert_eq!(entry.status, HolderStatus::Running);
    }
    observer
}

fn finish(paths: &Paths, observer: &mut Observer, b: &Holder) {
    until("ur left the client list", || {
        clients(paths).is_empty().then_some(())
    });
    let (_, holders) = watch(paths);
    assert_eq!(
        find(&holders, b.id().as_str()).status,
        HolderStatus::Running
    );
    let mut command = Observer::new(paths);
    command.send(
        1,
        RequestBody::StopHolder {
            holder: b.id().as_str().into(),
        },
    );
    assert_eq!(command.reply(1), ResponseBody::Stopping);
    let stopped = change(observer);
    assert_eq!(stopped.id, b.id().as_str());
    assert_exit(&stopped, ChildExit::Signal(15));
}

struct Monitor {
    handle: AnyWindowHandle,
    view: Entity<Client>,
}

impl Monitor {
    async fn open(cx: &mut TestAppContext, paths: &Paths, notice: Option<String>) -> Self {
        // Real socket workers wake the foreground task from OS threads.
        cx.executor().allow_parking();
        cx.update(init);
        // The test platform's appearance is light, as is Kit's default theme.
        cx.update(|cx| Theme::change(ThemeMode::Dark, None, cx));
        let socket = paths.socket();
        let (handle, view) = cx
            .update(|cx| {
                gpui_kit::open_window(window::options(cx), cx, move |window, cx| {
                    cx.new(|cx| Client::new(socket, notice, window, cx))
                })
            })
            .await
            .unwrap();
        cx.update(|cx| assert!(!cx.theme().is_dark(), "ignored the system appearance"));
        Self { handle, view }
    }

    fn frame<T>(
        &self,
        cx: &mut TestAppContext,
        check: impl FnOnce(&mut Window, &mut App) -> T,
    ) -> T {
        cx.run_until_parked();
        cx.update_window(self.handle, |_, window, cx| {
            window.render_frame(cx);
            check(window, cx)
        })
        .unwrap()
    }

    fn until_window(
        &self,
        cx: &mut TestAppContext,
        what: &str,
        mut probe: impl FnMut(&mut Window, &mut App) -> bool,
    ) {
        let deadline = Instant::now() + HANG;
        loop {
            if self.frame(cx, |window, cx| {
                let done = probe(window, cx);
                assert!(
                    done || Instant::now() < deadline,
                    "test hung: {what}; {:?}",
                    window.elements()
                );
                done
            }) {
                break;
            }
            cx.executor().advance_clock(RETRY);
            // Don't spin rendering frames while waiting on a real process.
            thread::sleep(Duration::from_millis(10));
        }
    }

    /// Runs the window until `source` yields.
    fn next<T>(&self, cx: &mut TestAppContext, what: &str, source: &Receiver<T>) -> T {
        let mut received = None;
        self.until_window(cx, what, |_, _| {
            received = source.try_recv().ok();
            received.is_some()
        });
        received.unwrap()
    }

    fn online(&self, cx: &mut TestAppContext, welcome: &Welcome) {
        self.until_window(cx, "welcome and snapshot", |window, cx| {
            let ConnectionState::Online {
                welcome: actual,
                watch: Some(_),
                ..
            } = &self.view.read(cx).daemon
            else {
                return false;
            };
            assert_eq!(actual, welcome);
            assert!(window.find_by_label(&format!("Ur {BUILD_ID}")).visible());
            assert!(
                window
                    .find_by_label(&format!("urd {}", welcome.build))
                    .visible()
            );
            assert_ne!(window.find("start").disabled(), Some(true));
            true
        });
    }

    fn retrying(&self, cx: &mut TestAppContext) {
        self.until_window(cx, "failed reconnect attempt", |window, _| {
            window
                .try_find_by_label(RETRYING)
                .is_some_and(|e| e.visible())
        });
        self.frame(cx, |window, _| {
            assert!(window.find_by_label("Showing last known status.").visible());
            assert!(window.try_find("daemon-build").is_none());
            let buttons = window.find_all_by_role(Role::Button);
            assert!(
                buttons
                    .iter()
                    .all(|b| b.visible() && b.disabled() == Some(true))
            );
        });
    }

    /// Resizes the window so the list shows `rows` of the first row's height.
    fn fit(&self, cx: &mut TestAppContext, first: &str, rows: f32) {
        let height = self.frame(cx, |window, cx| {
            window.press("home", cx);
            let item = window.find(row(first)).bounds();
            item.top() + item.size.height * rows
        });
        cx.simulate_window_resize(self.handle, size(px(640.), height));
    }

    fn close(self, cx: &mut TestAppContext) {
        self.frame(cx, |window, cx| window.press("cmd-w", cx));
        let view = self.view.downgrade();
        drop(self);
        cx.update(|cx| assert_eq!(cx.windows().len(), 0));
        cx.run_until_parked();
        assert!(view.upgrade().is_none());
    }
}

fn row(id: &str) -> String {
    format!("holder-{id}")
}

fn showing(window: &mut Window, id: &str, status: &str) -> bool {
    if !window.try_find(row(id)).is_some_and(|item| item.visible()) {
        return false;
    }
    let state = window.within(row(id)).find("status");
    state.visible() && state.label() == Some(status)
}

fn details(window: &mut Window, id: &str) -> String {
    let line = window.within(row(id)).find("details");
    assert!(line.visible());
    line.label().unwrap().to_owned()
}

fn listed(window: &mut Window) -> Vec<String> {
    window
        .find_all_by_role(Role::ListItem)
        .iter()
        .map(|item| item.label().unwrap().to_owned())
        .collect()
}

#[gpui_kit::test]
async fn window_follows_a_replacement_urd(cx: &mut TestAppContext) {
    let (_root, paths) = roots();
    let _guard = KillHolders(paths.holders());
    let (a, b) = controlled(&paths);
    let (aid, bid) = (a.id().as_str(), b.id().as_str());
    let daemon = start(&paths);
    let first = adopted(&paths, &daemon, &a, &b, false);
    let ui = Monitor::open(cx, &paths, None).await;
    ui.online(cx, &first.welcome);
    one_client(&paths, std::process::id());
    ui.until_window(cx, "both running", |window, _| {
        showing(window, aid, "Running") && showing(window, bid, "Running")
    });
    ui.frame(cx, |window, _| {
        assert_eq!(details(window, aid), held(&a));
        assert_eq!(details(window, bid), held(&b));
    });
    shutdown(daemon);
    ui.retrying(cx);
    ui.frame(cx, |window, _| {
        assert_eq!(window.find_all_by_role(Role::Button).len(), 3);
        assert!(showing(window, aid, "Running") && showing(window, bid, "Running"));
    });
    during_outage(&a);
    let daemon = start(&paths);
    let observer = adopted(&paths, &daemon, &a, &b, true);
    assert_ne!(observer.welcome.pid, first.welcome.pid);
    ui.online(cx, &observer.welcome);
    one_client(&paths, std::process::id());
    ui.until_window(cx, "the replacement's statuses", |window, _| {
        showing(window, aid, "Exited · code 7") && showing(window, bid, "Running")
    });
    ui.frame(cx, |window, _| {
        assert_eq!(details(window, aid), held(&a));
        assert_eq!(details(window, bid), held(&b));
        assert_eq!(window.within(row(aid)).find("stop").disabled(), Some(true));
        assert_ne!(window.within(row(bid)).find("stop").disabled(), Some(true));
    });
    let _daemon = lose_stop(&ui, cx, &paths, daemon, bid);
    // The replacement lists only directories it found, so A's ended row is gone.
    ui.frame(cx, |window, _| {
        assert_eq!(listed(window), [format!("Holder {bid}")]);
    });
    let (mut observer, _) = watch(&paths);
    ui.close(cx);
    finish(&paths, &mut observer, &b);
}

#[gpui_kit::test]
async fn window_shows_approval_instead_of_a_registration_error(cx: &mut TestAppContext) {
    let (_root, paths) = roots();
    let denied = || Err(anyhow::anyhow!("denied"));
    assert_eq!(launch_notice(Ok(()), service::Status::Enabled), None);
    assert_eq!(
        launch_notice(denied(), service::Status::NotFound).as_deref(),
        Some("Couldn’t register urd: denied")
    );
    let notice = launch_notice(denied(), service::Status::RequiresApproval);
    let ui = Monitor::open(cx, &paths, notice).await;
    ui.until_window(cx, "failed first connection", |window, _| {
        window.try_find_by_label(RETRYING).is_some()
    });
    ui.frame(cx, |window, _| {
        assert!(
            window
                .find_by_label("Allow Ur in System Settings → Login Items & Extensions.")
                .visible()
        );
    });
    let _daemon = start(&paths);
    ui.online(cx, &Observer::new(&paths).welcome);
    ui.frame(cx, |window, _| assert!(window.try_find("notice").is_none()));
    // A minimized window is not main, so the menu has no window to ask.
    VisualTestContext::from_window(ui.handle, cx).deactivate_window();
    cx.update(|cx| {
        assert!(cx.active_window().is_none());
        assert!(cx.is_action_available(&window::Quit), "Quit needs a window");
    });
    ui.close(cx);
}

fn check_layout(ui: &Monitor, cx: &mut TestAppContext, a: &str, b: &str) {
    for (scale, mode) in [(1., ThemeMode::Light), (2., ThemeMode::Dark)] {
        cx.simulate_window_scale_factor_change(ui.handle, scale);
        cx.update(|cx| Theme::change(mode, None, cx));
        ui.frame(cx, |window, _| {
            let rows = window.find_all_by_role(Role::ListItem);
            assert_eq!(rows.len(), 2);
            assert_eq!(rows[0].label(), Some(format!("Holder {a}").as_str()));
            assert_eq!(rows[1].label(), Some(format!("Holder {b}").as_str()));
            assert!(rows[0].bounds().bottom() <= rows[1].bounds().top());
            for id in [a, b] {
                let details = window.within(row(id)).find("details").bounds();
                let stop = window.within(row(id)).find("stop").bounds();
                assert_eq!(details.left(), window.find("client-build").bounds().left());
                assert_eq!(stop.right(), window.find("start").bounds().right());
                assert!(stop.bottom() <= details.top());
            }
        });
    }
    let original =
        cx.update(|cx| Theme::update(cx, |theme| std::mem::replace(&mut theme.font_size, px(20.))));
    ui.fit(cx, a, 1.5);
    ui.frame(cx, |window, cx| {
        window.press("home", cx);
        let top = window.within(row(a)).find("stop");
        assert!(top.visible());
        assert_eq!(top.bounds().right(), window.find("start").bounds().right());
        let before = window.find(row(b)).bounds().top();
        window.press("end", cx);
        assert!(window.find(row(b)).bounds().top() < before);
        assert!(window.within(row(b)).find("stop").visible());
        window.press("pageup", cx);
        assert!(window.within(row(a)).find("stop").visible());
        window.press("pagedown", cx);
        assert!(window.find(row(b)).bounds().top() < before);
        window.press("home", cx);
        assert_eq!(window.within(row(a)).find("stop").bounds(), top.bounds());
        assert!(ui.view.read(cx).focus.contains_focused(window, cx));
    });
    // Short enough that the focused row leaves the list.
    ui.fit(cx, a, 0.9);
    ui.frame(cx, |window, cx| {
        for _ in 0..3 {
            if window.within(row(a)).find("stop").focused() == Some(true) {
                break;
            }
            window.press("tab", cx);
        }
        assert_eq!(window.within(row(a)).find("stop").focused(), Some(true));
        window.press("end", cx);
        assert!(window.try_find(row(a)).is_none());
    });
    ui.frame(cx, |window, cx| {
        assert!(ui.view.read(cx).focus.is_focused(window));
        window.press("home", cx);
        assert!(window.within(row(a)).find("stop").visible());
    });
    cx.update(|cx| Theme::update(cx, |theme| theme.font_size = original));
    cx.simulate_window_resize(ui.handle, size(px(900.), px(720.)));
}

/// Hides the holder's control socket, so `urd` cannot pass the stop on.
fn refuse_stop(ui: &Monitor, cx: &mut TestAppContext, paths: &Paths, id: &str) {
    let control = paths.holders().join(id).join("ctl");
    let hidden = control.with_extension("hidden");
    fs::rename(&control, &hidden).unwrap();
    ui.frame(cx, |window, cx| window.within(row(id)).click("stop", cx));
    ui.until_window(cx, "refused stop", |window, _| {
        window.try_find("notice").is_some_and(|notice| {
            let text = notice.label().unwrap();
            assert!(text.starts_with(&format!("Couldn’t stop holder {id}: ")));
            notice.visible()
        })
    });
    ui.frame(cx, |window, _| {
        assert_ne!(window.within(row(id)).find("stop").disabled(), Some(true));
    });
    fs::rename(hidden, control).unwrap();
}

/// Kills a stopped `urd` holding an unread stop, then starts another.
fn lose_stop(
    ui: &Monitor,
    cx: &mut TestAppContext,
    paths: &Paths,
    daemon: Daemon,
    id: &str,
) -> Daemon {
    daemon.signal(Signal::STOP);
    ui.frame(cx, |window, cx| window.within(row(id)).click("stop", cx));
    ui.frame(cx, |window, _| assert!(showing(window, id, "Stopping")));
    drop(daemon);
    ui.until_window(cx, "unknown stop result", |window, _| {
        window
            .try_find_by_label("Command result unknown. Checking holder status.")
            .is_some_and(|notice| notice.visible())
    });
    let daemon = start(paths);
    ui.online(cx, &Observer::new(paths).welcome);
    ui.frame(cx, |window, _| {
        assert!(window.try_find("notice").is_none());
        assert!(showing(window, id, "Running"));
    });
    daemon
}

/// Starts a second holder in a window too short for two rows, so only the
/// list's own scrolling makes it visible.
fn start_revealed(
    ui: &Monitor,
    cx: &mut TestAppContext,
    a: &str,
    observer: &mut Observer,
) -> HolderInfo {
    ui.fit(cx, a, 0.9);
    ui.frame(cx, |window, cx| window.click("start", cx));
    let holder = change(observer);
    assert_eq!(holder.status, HolderStatus::Running);
    let id = row(&holder.id);
    ui.until_window(cx, "revealed addition", |window, _| {
        window.try_find(id.clone()).is_some() && window.within(id.clone()).find("stop").visible()
    });
    cx.simulate_window_resize(ui.handle, size(px(900.), px(720.)));
    holder
}

fn start_quiet(paths: &Paths, observer: &mut Observer) -> HolderInfo {
    let mut command = Observer::named(paths, "observer");
    command.send(
        1,
        RequestBody::StartHolder {
            args: vec!["--interval".into(), "3600000".into()],
        },
    );
    let ResponseBody::Started { holder } = command.reply(1) else {
        panic!("expected started")
    };
    let a = change(observer);
    assert_eq!(a.id, holder.id);
    assert_eq!(a.status, HolderStatus::Running);
    a
}

#[gpui_kit::test]
async fn window_watches_holders_and_controls_the_right_ticker(cx: &mut TestAppContext) {
    let (_root, paths) = roots();
    let _guard = KillHolders(paths.holders());
    let ui = Monitor::open(cx, &paths, None).await;
    ui.until_window(cx, "initial failed connect", |window, _| {
        window
            .try_find_by_label(RETRYING)
            .is_some_and(|e| e.visible())
    });
    ui.frame(cx, |window, cx| {
        assert!(window.find_by_label(&format!("Ur {BUILD_ID}")).visible());
        assert!(window.try_find("daemon-build").is_none());
        assert_eq!(window.find("start").disabled(), Some(true));
        window.click("start", cx);
    });
    let daemon = start(&paths);
    let (mut observer, snapshot) = watch(&paths);
    assert_eq!(snapshot, []);
    assert_eq!(observer.welcome.pid, daemon.pid());
    ui.online(cx, &observer.welcome);
    ui.frame(cx, |window, _| {
        assert!(window.find_by_label("No holders.").visible());
    });
    one_client(&paths, std::process::id());

    let a = start_quiet(&paths, &mut observer);
    ui.until_window(cx, "watched addition A", |window, _| {
        showing(window, &a.id, "Running")
    });
    ui.frame(cx, |window, _| {
        assert_eq!(details(window, &a.id), describe(a.pid, a.child, &a.build));
    });
    let b = start_revealed(&ui, cx, &a.id, &mut observer);
    assert_ne!(a.id, b.id);
    let (_, running) = watch(&paths);
    assert_eq!(running.len(), 2);
    assert_eq!((&running[0].id, &running[1].id), (&a.id, &b.id));
    check_layout(&ui, cx, &a.id, &b.id);
    refuse_stop(&ui, cx, &paths, &a.id);
    ui.frame(cx, |window, cx| window.within(row(&b.id)).click("stop", cx));
    let stopped = change(&mut observer);
    assert_eq!(stopped.id, b.id);
    assert_exit(&stopped, ChildExit::Signal(15));
    ui.until_window(cx, "B exit", |window, cx| {
        showing(window, &b.id, "Exited · signal 15") && ui.view.read(cx).rows[1] == stopped
    });
    let (_, snapshot) = watch(&paths);
    assert_eq!(snapshot[0].status, HolderStatus::Running);
    assert_eq!(snapshot[1], stopped);
    ui.frame(cx, |window, cx| {
        assert_eq!(
            window.within(row(&b.id)).find("stop").disabled(),
            Some(true)
        );
        window.within(row(&b.id)).click("stop", cx);
        assert!(showing(window, &a.id, "Running"));
        for _ in 0..3 {
            if window.find("start").focused() == Some(true) {
                break;
            }
            window.press("tab", cx);
        }
        assert_eq!(window.find("start").focused(), Some(true));
        window.press("tab", cx);
        assert_eq!(window.within(row(&a.id)).find("stop").focused(), Some(true));
        window.press("shift-tab", cx);
        assert_eq!(window.find("start").focused(), Some(true));
        window.press("tab", cx);
        window.press("space", cx);
    });
    let stopped = change(&mut observer);
    assert_eq!(stopped.id, a.id);
    assert_exit(&stopped, ChildExit::Signal(15));
    ui.close(cx);
    until("client disconnected on close", || {
        clients(&paths).is_empty().then_some(())
    });
    let (probe, final_rows) = watch(&paths);
    assert_eq!(probe.welcome.pid, daemon.pid());
    assert_eq!(final_rows.len(), 2);
}

/// One connection to a stand-in for `urd` that records every request.
struct Scripted {
    replies: UnixStream,
    requests: Receiver<Request>,
}

impl Scripted {
    /// Accepts the next connection on the daemon's socket and welcomes it as `build`.
    fn listen(paths: &Paths, build: &'static str) -> Receiver<Self> {
        fs::create_dir_all(paths.state()).unwrap();
        let _ = fs::remove_file(paths.socket());
        let listener = UnixListener::bind(paths.socket()).unwrap();
        let (accepted, connection) = mpsc::channel();
        thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            // Later attempts fail until the next listener.
            drop(listener);
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let _: Hello = read_message(&mut reader).unwrap().unwrap();
            let welcome = Welcome {
                protocol: PROTOCOL,
                build: build.into(),
                pid: 1,
            };
            write_message(&stream, &HelloReply::Welcome(welcome)).unwrap();
            let (sender, requests) = mpsc::channel();
            let replies = stream;
            accepted.send(Self { replies, requests }).unwrap();
            while let Ok(Some(request)) = read_message(&mut reader) {
                if sender.send(request).is_err() {
                    break;
                }
            }
        });
        connection
    }

    fn reply(&self, body: ResponseBody) {
        write_message(&self.replies, &Response { id: 1, body }).unwrap();
    }

    fn expect_closed(&self) {
        match self.requests.recv_timeout(HANG) {
            Err(mpsc::RecvTimeoutError::Disconnected) => (),
            Err(mpsc::RecvTimeoutError::Timeout) => panic!("test hung: client did not close"),
            Ok(request) => panic!("unexpected trailing request: {request:?}"),
        }
    }
}

fn scripted(id: &str, pid: u32, status: HolderStatus) -> HolderInfo {
    HolderInfo {
        id: id.into(),
        pid,
        child: pid + 1,
        build: "hold".into(),
        status,
    }
}

#[gpui_kit::test]
async fn window_sends_one_watch_and_only_the_commands_clicked(cx: &mut TestAppContext) {
    let (_root, paths) = roots();
    let listening = Scripted::listen(&paths, "first");
    let ui = Monitor::open(cx, &paths, None).await;
    let first = ui.next(cx, "first connection", &listening);
    let watch = Request {
        id: 1,
        body: RequestBody::WatchHolders,
    };
    assert_eq!(ui.next(cx, "first watch", &first.requests), watch);
    let ended = HolderStatus::Exited {
        exit: ChildExit::Code(7),
    };
    first.reply(ResponseBody::Holders {
        holders: vec![
            scripted("a", 10, HolderStatus::Running),
            scripted("b", 20, HolderStatus::Running),
            scripted("c", 30, ended),
        ],
    });
    first.reply(ResponseBody::Holder {
        holder: scripted("d", 40, HolderStatus::Running),
    });
    ui.until_window(cx, "snapshot and addition", |window, _| {
        showing(window, "d", "Running")
    });
    first.reply(ResponseBody::Holder {
        holder: scripted("d", 40, ended),
    });
    ui.until_window(cx, "exit update without output", |window, _| {
        showing(window, "d", "Exited · code 7")
    });
    ui.frame(cx, |window, cx| {
        assert_eq!(
            listed(window),
            ["Holder a", "Holder b", "Holder c", "Holder d"]
        );
        assert!(showing(window, "a", "Running") && showing(window, "b", "Running"));
        assert!(showing(window, "c", "Exited · code 7"));
        assert_eq!(details(window, "c"), describe(30, 31, "hold"));
        assert_eq!(window.within(row("c")).find("stop").disabled(), Some(true));
        window.within(row("b")).click("stop", cx);
    });
    let stop = Request {
        id: 2,
        body: RequestBody::StopHolder { holder: "b".into() },
    };
    assert_eq!(ui.next(cx, "first stop", &first.requests), stop);
    ui.frame(cx, |window, cx| window.click("start", cx));
    let start = Request {
        id: 3,
        body: RequestBody::StartHolder { args: vec![] },
    };
    assert_eq!(ui.next(cx, "first start", &first.requests), start);

    // End replies without acknowledging either command. Keep reading until
    // the client closes so a trailing request can't hide behind the last click.
    first.replies.shutdown(Shutdown::Write).unwrap();
    ui.retrying(cx);
    first.expect_closed();
    ui.frame(cx, |window, _| {
        assert!(
            window
                .find_by_label("Command result unknown. Checking holder status.")
                .visible()
        );
        assert_eq!(listed(window).len(), 4);
    });

    let listening = Scripted::listen(&paths, "second");
    let second = ui.next(cx, "second connection", &listening);
    assert_eq!(ui.next(cx, "second watch", &second.requests), watch);
    second.reply(ResponseBody::Holders {
        holders: vec![
            scripted("b", 20, HolderStatus::Running),
            scripted("e", 50, HolderStatus::Running),
        ],
    });
    ui.until_window(cx, "the second snapshot", |window, _| {
        showing(window, "e", "Running")
    });
    ui.frame(cx, |window, cx| {
        assert_eq!(listed(window), ["Holder b", "Holder e"]);
        assert!(showing(window, "b", "Running"));
        assert!(window.try_find("notice").is_none());
        assert!(window.find_by_label("urd second").visible());
        window.within(row("e")).click("stop", cx);
    });
    // Anything repeated from the first connection would arrive first.
    let stop = Request {
        id: 2,
        body: RequestBody::StopHolder { holder: "e".into() },
    };
    assert_eq!(ui.next(cx, "second stop", &second.requests), stop);
    ui.close(cx);
    second.expect_closed();
}
