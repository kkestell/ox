//! The holder monitor and the installer's client shutdown step.

mod tail;
#[cfg(test)]
mod tests;
mod transport;
mod watch;
mod window;

use std::io;
use std::path::PathBuf;
use std::thread;
use std::time::{Duration, Instant};

use anyhow::{Context as _, Result, bail};
use gpui_kit::component::Theme;
use gpui_kit::{
    App, AppContext, AsyncWindowContext, Context, FocusHandle, ScrollStrategy, Subscription, Task,
    TaskExt, UniformListScrollHandle, WeakEntity, Window,
};
use objc2_app_kit::NSRunningApplication;
use objc2_foundation::NSString;
use rustix::io::Errno;
use rustix::process::{Pid, Signal, getpid, kill_process, test_kill_process};

use ur_protocol::{Paths, Request, Response, ResponseBody, Welcome};

use crate::{BUNDLE_ID, install, service};
use transport::{Connected, Link};
use watch::{Row, Update, Watch};

const RETRY: Duration = Duration::from_millis(250);

/// How long to wait for a client to exit after `SIGTERM`.
const QUIT_WAIT: Duration = Duration::from_secs(10);

/// Runs the client until it is quit or receives `SIGTERM`.
pub fn run() -> Result<()> {
    let socket = Paths::from_env()?.socket();
    let notice = install::app_bundle(&std::env::current_exe()?)
        .and_then(|_| launch_notice(service::ensure_registered(), service::status()));
    gpui_kit::application()
        .with_assets(gpui_kit::assets::Assets)
        .run(move |cx| {
            init(cx);
            cx.on_window_closed(|cx, _| cx.quit()).detach();
            gpui_kit::open_window(window::options(cx), cx, move |window, cx| {
                cx.new(|cx| Client::new(socket, notice, window, cx))
            })
            .detach_and_log_err(cx);
        });
    Ok(())
}

fn launch_notice(result: Result<()>, status: service::Status) -> Option<String> {
    if status == service::Status::RequiresApproval {
        return Some("Allow Ur in System Settings → Login Items & Extensions.".into());
    }
    result
        .err()
        .map(|error| format!("Couldn’t register urd: {error:#}"))
}

fn init(cx: &mut App) {
    gpui_kit::init(cx);
    window::bind_keys(cx);
}

enum Daemon {
    Connecting,
    Retrying(Failure),
    Online {
        welcome: Welcome,
        link: Link,
        watch: Option<Watch>,
    },
}

enum Failure {
    Disconnected,
    Connect(String),
    Stream(String),
}

struct Client {
    daemon: Daemon,
    rows: Vec<Row>,
    launch_notice: Option<String>,
    command_notice: Option<String>,
    scroll: UniformListScrollHandle,
    focus: FocusHandle,
    _focus_lost: Subscription,
    _appearance: Subscription,
    _connection: Task<()>,
}

impl Client {
    fn new(
        socket: PathBuf,
        notice: Option<String>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        window.set_window_title("Ur");
        // Kit starts light and leaves following the system to the application.
        // GPUI also reports the appearance once after it opens the window.
        let appearance = cx.observe_window_appearance(window, |_, window, cx| {
            Theme::sync_system_appearance(Some(window), cx);
        });
        let focus = cx.focus_handle();
        focus.focus(window, cx);
        let focus_lost = cx.on_focus_lost(window, |this, window, cx| {
            window
                .focus_lost_restore_target(cx)
                .as_ref()
                .unwrap_or(&this.focus)
                .focus(window, cx);
        });
        let connection = cx.spawn_in(window, async move |this, cx| {
            loop {
                let failure = match transport::connect(socket.clone()).await {
                    Ok(connected) => match Self::stream(&this, connected, cx).await {
                        Ok(failure) => failure,
                        Err(_) => return, // Window closed.
                    },
                    Err(error) => Failure::Connect(error.to_string()),
                };
                if this
                    .update_in(cx, |client, _, cx| client.disconnected(failure, cx))
                    .is_err()
                {
                    return;
                }
                cx.background_executor().timer(RETRY).await;
            }
        });
        Self {
            daemon: Daemon::Connecting,
            rows: Vec::new(),
            launch_notice: notice,
            command_notice: None,
            scroll: UniformListScrollHandle::new(),
            focus,
            _focus_lost: focus_lost,
            _appearance: appearance,
            _connection: connection,
        }
    }

    // Only weak-window update errors terminate the task. All transport and
    // stream errors retire this connection and go through the same retry.
    async fn stream(
        this: &WeakEntity<Self>,
        connected: Connected,
        cx: &mut AsyncWindowContext,
    ) -> Result<Failure> {
        let Connected {
            welcome,
            link,
            replies,
        } = connected;
        if let Err(error) = this.update_in(cx, |client, _, cx| {
            client.launch_notice = None;
            link.send(watch::watch_holders())?;
            client.daemon = Daemon::Online {
                welcome,
                link,
                watch: None,
            };
            cx.notify();
            io::Result::Ok(())
        })? {
            return Ok(Failure::Stream(error.to_string()));
        }
        let mut batch = 0;
        while let Ok(reply) = replies.recv().await {
            if let Err(error) = this.update_in(cx, |client, _, cx| client.receive(reply?, cx))? {
                return Ok(Failure::Stream(error.to_string()));
            }
            batch += 1;
            if batch == 16 {
                cx.foreground_executor().spawn(async {}).await;
                batch = 0;
            }
        }
        Ok(Failure::Disconnected)
    }

    fn receive(&mut self, reply: Response, cx: &mut Context<Self>) -> io::Result<()> {
        let Daemon::Online { link, watch, .. } = &mut self.daemon else {
            return Err(io::Error::other("connection retired"));
        };
        if let Some(watch) = watch {
            match watch.receive(&mut self.rows, reply)? {
                Update::Unchanged => return Ok(()),
                Update::Changed => {}
                Update::Added(request) => {
                    link.send(request)?;
                    self.scroll
                        .scroll_to_item(self.rows.len() - 1, ScrollStrategy::Nearest);
                }
                Update::Rejected(message) => self.command_notice = Some(message),
            }
        } else {
            let Response {
                id: watch::WATCH,
                body: ResponseBody::Holders { holders },
            } = reply
            else {
                return Err(io::Error::other("expected holder snapshot"));
            };
            let (renewed, requests) = Watch::snapshot(&mut self.rows, holders);
            self.command_notice = None;
            *watch = Some(renewed);
            for request in requests {
                link.send(request)?;
            }
        }
        cx.notify();
        Ok(())
    }

    fn watch(&self) -> Option<&Watch> {
        match &self.daemon {
            Daemon::Online { watch, .. } => watch.as_ref(),
            _ => None,
        }
    }

    fn disconnected(&mut self, reason: Failure, cx: &mut Context<Self>) {
        if self.watch().is_some_and(Watch::has_pending_commands) {
            self.command_notice = Some("Command result unknown. Checking holder status.".into());
        }
        if matches!(self.daemon, Daemon::Online { .. }) {
            for row in &mut self.rows {
                row.tail.rewind();
            }
        }
        self.daemon = Daemon::Retrying(reason);
        cx.notify();
    }

    fn command(
        &mut self,
        request: impl FnOnce(&mut Watch, &[Row]) -> Option<Request>,
        cx: &mut Context<Self>,
    ) {
        if let Daemon::Online {
            link,
            watch: Some(watch),
            ..
        } = &mut self.daemon
            && let Some(request) = request(watch, &self.rows)
        {
            if let Err(error) = link.send(request) {
                self.disconnected(Failure::Stream(error.to_string()), cx);
            } else {
                self.command_notice = None;
                cx.notify();
            }
        }
    }
}

/// Sends `SIGTERM` to every running client except this process and waits for each to exit.
pub fn quit_running() -> Result<()> {
    let own = getpid();
    let running = NSRunningApplication::runningApplicationsWithBundleIdentifier(
        &NSString::from_str(BUNDLE_ID),
    );
    for application in running {
        // AppKit reports -1 for an application without a PID. Never signal a group.
        let Some(pid) = Pid::from_raw(application.processIdentifier().max(0)) else {
            continue;
        };
        if pid == own {
            continue;
        }
        match kill_process(pid, Signal::TERM) {
            Ok(()) => wait_for_exit(pid)?,
            Err(Errno::SRCH) => {}
            Err(error) => return Err(error).with_context(|| format!("signalling client {pid}")),
        }
    }
    Ok(())
}

fn wait_for_exit(pid: Pid) -> Result<()> {
    let deadline = Instant::now() + QUIT_WAIT;
    loop {
        match test_kill_process(pid) {
            Err(Errno::SRCH) => return Ok(()),
            Err(error) => return Err(error).with_context(|| format!("checking client {pid}")),
            Ok(()) if Instant::now() >= deadline => {
                bail!("client {pid} did not exit after SIGTERM")
            }
            Ok(()) => thread::sleep(Duration::from_millis(50)),
        }
    }
}
