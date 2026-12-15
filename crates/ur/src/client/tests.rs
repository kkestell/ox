//! Drive the production monitor against private, build-directory processes.

#[path = "../../../urd/tests/common/mod.rs"]
pub(super) mod common;
mod live;

use std::fs;
use std::io::{Read, Write};
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

use gpui_kit::{
    AnyWindowHandle, App, AppContext, Entity, Role, TestAppContext, VisualTestContext, Window,
    component::{ActiveTheme, Theme, ThemeMode},
    px, size,
    test::{TestQueryExt, TestWindowExt},
};
use rustix::process::Signal;
use ur_hold::{Holder, Starter};
use ur_protocol::{
    ChildExit, ClientInfo, ExitRecord, HolderInfo, HolderStatus, Paths, RequestBody, ResponseBody,
    Welcome,
};

use super::{Client, Daemon as ConnectionState, RETRY, init, launch_notice, window};
use crate::{BUILD_ID, service};
use common::{Client as Observer, Daemon, HANG, KillHolders, change, roots, until, watch};

const RETRYING: &str = "Can’t connect to urd. Retrying.";
const INITIAL: [&str; 2] = ["alpha 1\nalpha 2", "tick 1"];
const REPLAY: [&str; 2] = ["alpha 1\nalpha 2\nalpha é\nalpha 4", "tick 1\necho beta 2"];
const LIVE: [&str; 2] = [
    "alpha 1\nalpha 2\nalpha é\nalpha 4\nalpha 5",
    "tick 1\necho beta 2\necho beta 3",
];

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

fn exit(holder: &HolderInfo, expected: ChildExit) {
    assert_eq!(
        holder.status,
        HolderStatus::Exited {
            exit: ExitRecord {
                exit: expected,
                end: holder.stored
            }
        }
    );
}

fn follow(holder: &Holder, offset: u64, expected: &'static [u8]) {
    let holder = holder.clone();
    let worker = thread::spawn(move || {
        let mut bytes = vec![0; expected.len()];
        holder
            .follow(offset)
            .unwrap()
            .read_exact(&mut bytes)
            .unwrap();
        assert_eq!(bytes, expected);
    });
    until("controlled holder output", || {
        worker.is_finished().then_some(())
    });
    worker.join().unwrap();
}

fn controlled(paths: &Paths) -> (Holder, Holder) {
    let script = r"printf 'alpha 1\nalpha 2\nalpha \303'
IFS= read -r step || exit 1
printf '\251\nalpha 4\n'
IFS= read -r step || exit 1
printf 'alpha 5\n'
exit 7";
    let hold = bin_dir().join("ur-hold");
    let a = Starter::new(&hold, paths.holders(), "/bin/sh")
        .args(["-c", script])
        .start()
        .unwrap();
    let b = Starter::new(hold, paths.holders(), bin_dir().join("ur-ticker"))
        .args(["--interval", "3600000"])
        .start()
        .unwrap();
    follow(&a, 0, b"alpha 1\nalpha 2\nalpha \xc3");
    follow(&b, 0, b"tick 1\n");
    (a, b)
}

fn during_outage(a: &Holder, b: &Holder) {
    a.input().unwrap().write_all(b"go\n").unwrap();
    b.input().unwrap().write_all(b"beta 2\n").unwrap();
    follow(a, 23, b"\xa9\nalpha 4\n");
    follow(b, 7, b"echo beta 2\n");
}

fn after_restart(a: &Holder, b: &Holder) {
    a.input().unwrap().write_all(b"go\n").unwrap();
    b.input().unwrap().write_all(b"beta 3\n").unwrap();
}

fn adopted(paths: &Paths, daemon: &Daemon, a: &Holder, b: &Holder) -> Observer {
    let (observer, holders) = watch(paths);
    assert_eq!(observer.welcome.pid, daemon.pid());
    assert_eq!(holders.len(), 2);
    for holder in [a, b] {
        let info = holders
            .iter()
            .find(|h| h.id == holder.id().as_str())
            .unwrap();
        assert_eq!((info.pid, info.child), (holder.pid(), holder.child()));
        assert_eq!(info.status, HolderStatus::Running);
    }
    observer
}

fn finish(paths: &Paths, observer: &mut Observer, b: &Holder) {
    until("ur left the client list", || {
        clients(paths).is_empty().then_some(())
    });
    let (_, holders) = watch(paths);
    assert!(
        holders
            .iter()
            .any(|h| h.id == b.id().as_str() && h.status == HolderStatus::Running)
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
    exit(&stopped, ChildExit::Signal(15));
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

fn showing(window: &mut Window, id: &str, status: &str, output: &str) -> bool {
    if !window.try_find(row(id)).is_some_and(|item| item.visible()) {
        return false;
    }
    let scope = window.within(row(id));
    let state = scope.find("status");
    let tail = scope.find("tail");
    state.visible()
        && state.label() == Some(status)
        && tail.visible()
        && tail.value() == Some(output)
}

#[gpui_kit::test]
async fn window_resumes_each_tail_after_a_failed_attempt(cx: &mut TestAppContext) {
    let (_root, paths) = roots();
    let _guard = KillHolders(paths.holders());
    let (a, b) = controlled(&paths);
    let (aid, bid) = (a.id().as_str(), b.id().as_str());
    let daemon = start(&paths);
    let first = adopted(&paths, &daemon, &a, &b);
    let ui = Monitor::open(cx, &paths, None).await;
    ui.online(cx, &first.welcome);
    one_client(&paths, std::process::id());
    ui.until_window(
        cx,
        "two initial tails including the split character",
        |window, cx| {
            let position = |id| {
                let tail = &ui
                    .view
                    .read(cx)
                    .rows
                    .iter()
                    .find(|r| r.info.id == id)
                    .unwrap()
                    .tail;
                (tail.received(), tail.resume_offset())
            };
            showing(window, aid, "Running", INITIAL[0])
                && showing(window, bid, "Running", INITIAL[1])
                && position(aid) == (23, 16)
                && position(bid) == (7, 7)
        },
    );
    shutdown(daemon);
    ui.until_window(cx, "failed reconnect attempt", |window, _| {
        window
            .try_find_by_label(RETRYING)
            .is_some_and(|e| e.visible())
    });
    ui.frame(cx, |window, _| {
        assert!(
            window
                .find_by_label("Showing last known status and output.")
                .visible()
        );
        assert!(window.try_find("daemon-build").is_none());
        assert!(showing(window, aid, "Running", INITIAL[0]));
        assert!(showing(window, bid, "Running", INITIAL[1]));
        let buttons = window.find_all_by_role(Role::Button);
        assert_eq!(buttons.len(), 3);
        assert!(
            buttons
                .iter()
                .all(|b| b.visible() && b.disabled() == Some(true))
        );
    });
    during_outage(&a, &b);
    let daemon = start(&paths);
    let mut observer = adopted(&paths, &daemon, &a, &b);
    assert_ne!(observer.welcome.pid, first.welcome.pid);
    ui.online(cx, &observer.welcome);
    one_client(&paths, std::process::id());
    ui.until_window(cx, "both exact replay sequences", |window, _| {
        showing(window, aid, "Running", REPLAY[0]) && showing(window, bid, "Running", REPLAY[1])
    });
    after_restart(&a, &b);
    let ended = change(&mut observer);
    assert_eq!(ended.id, aid);
    exit(&ended, ChildExit::Code(7));
    ui.until_window(cx, "live tails after replay", |window, cx| {
        showing(window, aid, "Exited · code 7", LIVE[0])
            && showing(window, bid, "Running", LIVE[1])
            && ui
                .view
                .read(cx)
                .rows
                .iter()
                .any(|r| r.info.id == aid && r.tail.resume_offset() == ended.stored)
    });
    let _daemon = lose_stop(&ui, cx, &paths, daemon, bid);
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

fn final_preview(paths: &Paths, holder: &HolderInfo) -> String {
    let mut client = Observer::new(paths);
    client.send(
        1,
        RequestBody::Subscribe {
            holder: holder.id.clone(),
            offset: 0,
        },
    );
    let mut bytes = Vec::new();
    while (bytes.len() as u64) < holder.stored {
        let ResponseBody::Output { offset, data } = client.reply(1) else {
            panic!("expected output")
        };
        assert_eq!(offset, bytes.len() as u64);
        bytes.extend(data);
    }
    assert_eq!(bytes.len() as u64, holder.stored);
    let text = String::from_utf8(bytes).unwrap();
    let lines = text
        .split_inclusive('\n')
        .filter_map(|line| line.strip_suffix('\n'))
        .collect::<Vec<_>>();
    lines[lines.len().saturating_sub(5)..].join("\n")
}

fn check_layout(ui: &Monitor, cx: &mut TestAppContext, a: &str, b: &str) {
    ui.frame(cx, |window, _| {
        let scope = window.within(row(a));
        let tail = scope.find("tail").bounds();
        // Lines are keyed by their ends: `tick 1` above `echo only-a`.
        let [tick, echo] = [7_u64, 19].map(|end| scope.find(end).bounds());
        assert!(tail.top() <= tick.top() && tick.bottom() <= echo.top());
        assert!(echo.bottom() <= tail.bottom());
    });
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
                let tail = window.within(row(id)).find("tail").bounds();
                let stop = window.within(row(id)).find("stop").bounds();
                assert_eq!(tail.left(), window.find("client-build").bounds().left());
                assert_eq!(stop.right(), window.find("start").bounds().right());
                assert!(stop.bottom() <= tail.top());
            }
        });
    }
    cx.simulate_window_resize(ui.handle, size(px(640.), px(400.)));
    let original =
        cx.update(|cx| Theme::update(cx, |theme| std::mem::replace(&mut theme.font_size, px(20.))));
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
    cx.simulate_window_resize(ui.handle, size(px(640.), px(250.)));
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

fn wait_for_ticks(ui: &Monitor, cx: &mut TestAppContext, a: &str, b: &str) {
    let mut previous = None;
    ui.until_window(cx, "consecutive live ticks in B", |window, _| {
        assert!(showing(window, a, "Running", "tick 1\necho only-a"));
        if window.try_find(row(b)).is_none() {
            return false;
        }
        let scope = window.within(row(b));
        assert_eq!(scope.find("status").label(), Some("Running"));
        let tail = scope.find("tail");
        assert!(tail.visible());
        let ticks = tail
            .value()
            .unwrap_or_default()
            .lines()
            .map(|line| line.strip_prefix("tick ").unwrap().parse::<u64>().unwrap())
            .collect::<Vec<_>>();
        let Some(&last) = ticks.last() else {
            return false;
        };
        assert_eq!(
            ticks,
            (last.saturating_sub(4).max(1)..=last).collect::<Vec<_>>()
        );
        let first = *previous.get_or_insert(last);
        last > first
    });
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
    ui.frame(cx, |window, _| {
        assert!(showing(window, id, "Stopping", LIVE[1]));
    });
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
        assert!(showing(window, id, "Running", LIVE[1]));
    });
    daemon
}

/// Starts a second holder in a window too short for two rows, so only the
/// list's own scrolling makes it visible.
fn start_revealed(ui: &Monitor, cx: &mut TestAppContext, observer: &mut Observer) -> HolderInfo {
    cx.simulate_window_resize(ui.handle, size(px(640.), px(250.)));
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
        assert!(
            window
                .find_by_label("No holders. Start a holder to see its output.")
                .visible()
        );
    });
    one_client(&paths, std::process::id());

    let a = start_quiet(&paths, &mut observer);
    ui.until_window(cx, "watched addition A and first tick", |window, _| {
        showing(window, &a.id, "Running", "tick 1")
    });
    Holder::open(&paths.holders(), &a.id.parse().unwrap())
        .unwrap()
        .input()
        .unwrap()
        .write_all(b"only-a\n")
        .unwrap();
    ui.until_window(cx, "echo in A", |window, _| {
        showing(window, &a.id, "Running", "tick 1\necho only-a")
    });
    let b = start_revealed(&ui, cx, &mut observer);
    assert_ne!(a.id, b.id);
    wait_for_ticks(&ui, cx, &a.id, &b.id);
    let (_, running) = watch(&paths);
    assert_eq!(running.len(), 2);
    assert_eq!((&running[0].id, &running[1].id), (&a.id, &b.id));
    check_layout(&ui, cx, &a.id, &b.id);
    refuse_stop(&ui, cx, &paths, &a.id);
    ui.frame(cx, |window, cx| window.within(row(&b.id)).click("stop", cx));
    let stopped = change(&mut observer);
    assert_eq!(stopped.id, b.id);
    exit(&stopped, ChildExit::Signal(15));
    let preview = final_preview(&paths, &stopped);
    ui.until_window(cx, "B exit and final output", |window, cx| {
        showing(window, &b.id, "Exited · signal 15", &preview)
            && ui.view.read(cx).rows[1].info == stopped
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
        assert!(showing(window, &a.id, "Running", "tick 1\necho only-a"));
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
    exit(&stopped, ChildExit::Signal(15));
    ui.close(cx);
    until("client disconnected on close", || {
        clients(&paths).is_empty().then_some(())
    });
    let (probe, final_rows) = watch(&paths);
    assert_eq!(probe.welcome.pid, daemon.pid());
    assert_eq!(final_rows.len(), 2);
}
