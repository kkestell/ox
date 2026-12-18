//! The conversation window and the installer's client shutdown step.

mod conversation;
#[cfg(test)]
mod tests;
mod transport;
mod watch;
mod window;

use std::collections::BTreeMap;
use std::io;
use std::path::PathBuf;
use std::thread;
use std::time::{Duration, Instant};

use anyhow::{Context as _, Result, bail};
use gpui_kit::component::{
    Theme,
    input::{InputEvent, TextareaState},
    list::{ListEvent, ListState},
    select::{SelectEvent, SelectState},
};
use gpui_kit::{
    App, AppContext, AsyncWindowContext, Context, Entity, FocusHandle, Pixels, Subscription, Task,
    TaskExt, WeakEntity, Window, px,
};
use objc2_app_kit::NSRunningApplication;
use objc2_foundation::NSString;
use rustix::io::Errno;
use rustix::process::{Pid, Signal, getpid, kill_process, test_kill_process};

use ur_protocol::{Paths, Request, RequestBody, SessionInfo, Settings};

use crate::{BUNDLE_ID, install, service};
use conversation::Transcript;
use transport::{Connected, Link};
use watch::{Pending, Watch};
use window::{Choice, Offered};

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
    Theme::update(cx, |theme| theme.font_size = px(14.));
    window::bind_keys(cx);
}

enum Daemon {
    Connecting,
    Retrying(String),
    Online {
        link: Link,
        watch: Box<Watch>,
        welcome: ur_protocol::Welcome,
    },
}

struct Client {
    daemon: Daemon,
    sessions: BTreeMap<i64, SessionInfo>,
    sidebar: Entity<ListState<window::Folders>>,
    selected: Option<i64>,
    show_archived: bool,
    transcript: Transcript,
    composer: Entity<TextareaState>,
    model: Entity<SelectState<Offered>>,
    effort: Entity<SelectState<Vec<Choice>>>,
    /// The harness, count of models listed and settings the selects were last set to show.
    shown: Option<(String, usize, Option<Settings>)>,
    /// Width of the model menu, set with the models it lists.
    model_menu: Pixels,
    launch_notice: Option<String>,
    command_notice: Option<String>,
    focus: FocusHandle,
    _subscriptions: Vec<Subscription>,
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
        let folders = window::Folders {
            client: cx.weak_entity(),
            sections: Vec::new(),
        };
        let sidebar = cx.new(|cx| ListState::new(folders, window, cx));
        let selection = cx.subscribe_in(&sidebar, window, |this, list, event, window, cx| {
            if let ListEvent::Confirm(ix) = event {
                let session = list.read(cx).delegate().sections[ix.section].1[ix.row];
                this.select(session, true, window, cx);
            }
        });
        let composer = cx.new(|cx| {
            TextareaState::new(window, cx)
                .auto_grow(1, 6)
                .submit_on_enter(true)
                .placeholder("Message")
        });
        let input = cx.subscribe_in(&composer, window, |this, _, event, _, cx| match event {
            InputEvent::PressEnter { shift: false, .. } => this.submit(cx),
            InputEvent::Change => cx.notify(),
            _ => (),
        });
        let model =
            cx.new(|cx| SelectState::new(Offered::new([]), None, window, cx).searchable(true));
        let model_chosen = cx.subscribe_in(&model, window, |this, _, event, window, cx| {
            if let SelectEvent::Confirm(Some(model)) = event {
                this.choose(Some(model), None, window, cx);
            }
        });
        let effort = cx.new(|cx| SelectState::new(Vec::new(), None, window, cx));
        let effort_chosen = cx.subscribe_in(&effort, window, |this, _, event, window, cx| {
            if let SelectEvent::Confirm(Some(effort)) = event {
                this.choose(None, Some(effort), window, cx);
            }
        });
        let connection = cx.spawn_in(window, async move |this, cx| {
            loop {
                let failure = match transport::connect(socket.clone()).await {
                    Ok(connected) => match Self::stream(&this, connected, cx).await {
                        Ok(failure) => failure,
                        Err(_) => return, // Window closed.
                    },
                    Err(error) => format!("Can’t connect to urd. Retrying. {error}"),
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
            sessions: BTreeMap::new(),
            sidebar,
            selected: None,
            show_archived: false,
            transcript: Transcript::default(),
            composer,
            model,
            effort,
            shown: None,
            model_menu: px(0.),
            launch_notice: notice,
            command_notice: None,
            focus,
            _subscriptions: vec![
                focus_lost,
                appearance,
                selection,
                input,
                model_chosen,
                effort_chosen,
            ],
            _connection: connection,
        }
    }

    // Only weak-window update errors terminate the task. All transport and
    // stream errors retire this connection and go through the same retry.
    async fn stream(
        this: &WeakEntity<Self>,
        connected: Connected,
        cx: &mut AsyncWindowContext,
    ) -> Result<String> {
        let Connected {
            link,
            replies,
            welcome,
        } = connected;
        if let Err(error) = this.update_in(cx, |client, _, cx| {
            client.launch_notice = None;
            link.send(Request {
                id: watch::HARNESSES,
                body: RequestBody::ListHarnesses,
            })?;
            link.send(Request {
                id: watch::LIST,
                body: RequestBody::WatchSessions,
            })?;
            client.daemon = Daemon::Online {
                link,
                watch: Box::default(),
                welcome,
            };
            cx.notify();
            io::Result::Ok(())
        })? {
            return Ok(error.to_string());
        }
        let mut batch = 0;
        while let Ok(reply) = replies.recv().await {
            if let Err(error) =
                this.update_in(cx, |client, window, cx| client.receive(reply?, window, cx))?
            {
                return Ok(format!("Reconnecting to urd. {error}"));
            }
            batch += 1;
            if batch == 16 {
                cx.foreground_executor().spawn(async {}).await;
                batch = 0;
            }
        }
        Ok("Reconnecting to urd".into())
    }

    fn disconnected(&mut self, reason: String, cx: &mut Context<Self>) {
        if let Daemon::Online { watch, .. } = &self.daemon
            && (watch.pending.values()).any(|p| !matches!(p, Pending::Models { .. }))
        {
            self.command_notice =
                Some("Command outcome unknown. Check the conversation before trying again.".into());
        }
        self.sidebar
            .update(cx, |list, cx| list.set_selectable(false, cx));
        self.daemon = Daemon::Retrying(reason);
        cx.notify();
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
