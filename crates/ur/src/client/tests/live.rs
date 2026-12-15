//! A real macOS desktop and the debug driver are required. Never run by default.

use std::io::BufRead;
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};

use serde_json::Value;

use super::*;

struct Driver {
    child: Child,
    input: ChildStdin,
    replies: Receiver<String>,
    captures: PathBuf,
}

impl Drop for Driver {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Driver {
    fn launch(paths: &Paths) -> Self {
        let captures = tempfile::Builder::new()
            .prefix("ur-window-")
            .tempdir_in("/tmp")
            .unwrap()
            .keep();
        let mut child = Command::new(bin_dir().join("ur"))
            .env("UR_STATE_DIR", paths.state())
            .env("UR_DATA_DIR", paths.data())
            .env("GPUI_KIT_DRIVER", "stdin")
            .env("GPUI_KIT_DRIVER_SIZE", "900x720")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let input = child.stdin.take().unwrap();
        let output = BufReader::new(child.stdout.take().unwrap());
        let (sender, replies) = mpsc::channel();
        let driver = Self {
            child,
            input,
            replies,
            captures,
        };
        thread::spawn(move || {
            for line in output.lines() {
                if sender.send(line.unwrap()).is_err() {
                    break;
                }
            }
        });
        driver
    }

    fn command(&mut self, command: &str) -> Value {
        writeln!(self.input, "{command}").unwrap();
        self.input.flush().unwrap();
        let line = self
            .replies
            .recv_timeout(HANG)
            .unwrap_or_else(|e| panic!("test hung or driver closed: {command}: {e}"));
        let reply: Value =
            serde_json::from_str(&line).unwrap_or_else(|e| panic!("{command}: {line}: {e}"));
        assert_eq!(reply["ok"], true, "{command}: {reply}");
        reply
    }

    fn window_id(&mut self) -> u64 {
        let reply = self.command("windows");
        let windows = reply["windows"].as_array().unwrap();
        assert_eq!(windows.len(), 1);
        assert_eq!(windows[0]["title"], "Ur");
        windows[0]["id"].as_u64().unwrap()
    }

    fn visible(&mut self, selector: &str) -> Vec<Value> {
        let reply = self.command(&format!("find {selector}"));
        reply["elements"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|e| e["visible"] == true)
            .cloned()
            .collect()
    }

    fn expect(&mut self, selector: &str, key: &str, expected: &str) -> Value {
        let deadline = Instant::now() + HANG;
        loop {
            let elements = self.visible(selector);
            if let [element] = elements.as_slice()
                && element[key] == expected
            {
                return element.clone();
            }
            assert!(
                Instant::now() < deadline,
                "test hung: {selector} {key} = {expected:?}; last: {elements:?}"
            );
        }
    }

    fn rows(&mut self, a: &Holder, b: &Holder, a_status: &str) {
        for (holder, status) in [(a, a_status), (b, "Running")] {
            let scope = row(holder.id().as_str());
            self.expect(&format!("id:status within={scope}"), "label", status);
            self.expect(
                &format!("id:details within={scope}"),
                "label",
                &held(holder),
            );
        }
    }

    fn builds(&mut self, welcome: &Welcome) {
        self.expect("id:client-build", "label", &format!("Ur {BUILD_ID}"));
        self.expect(
            "id:daemon-build",
            "label",
            &format!("urd {}", welcome.build),
        );
    }

    fn controls(&mut self, start_enabled: bool, stops: [(&Holder, bool); 2]) {
        let start = self.visible("id:start");
        assert_eq!(start.len(), 1);
        assert_eq!(start[0]["disabled"] == true, !start_enabled);
        for (holder, enabled) in stops {
            let stop = self.visible(&format!("id:stop within={}", row(holder.id().as_str())));
            assert_eq!(stop.len(), 1);
            assert_eq!(stop[0]["disabled"] == true, !enabled);
        }
    }

    fn alignment(&mut self) {
        let builds = self.visible("id:client-build");
        let details = self.visible("id:details");
        let buttons = self.visible("role:button");
        assert_eq!(builds.len(), 1);
        assert_eq!(details.len(), 2);
        assert_eq!(buttons.len(), 3);
        for line in details {
            assert_eq!(line["bounds"]["x"], builds[0]["bounds"]["x"]);
        }
        let right = |button: &Value| {
            button["bounds"]["x"].as_f64().unwrap() + button["bounds"]["width"].as_f64().unwrap()
        };
        assert!(
            buttons
                .iter()
                .all(|button| (right(button) - right(&buttons[0])).abs() < f64::EPSILON)
        );
    }

    fn capture(&mut self, name: &str) {
        let path = self.captures.join(format!("{name}.png"));
        self.command("frame");
        self.command(&format!("screenshot '{}'", path.display()));
        assert!(path.metadata().unwrap().len() > 0);
        println!("{}", path.display());
    }
}

#[test]
#[ignore = "opens a macOS window; run make test-client-window"]
fn macos_window_continues_across_a_restart() {
    let (_root, paths) = roots();
    let _guard = KillHolders(paths.holders());
    let (a, b) = controlled(&paths);
    let daemon = start(&paths);
    let first = adopted(&paths, &daemon, &a, &b, false);
    let mut ui = Driver::launch(&paths);
    let window = ui.window_id();
    ui.command("appearance light");
    ui.builds(&first.welcome);
    ui.rows(&a, &b, "Running");
    one_client(&paths, ui.child.id());
    ui.controls(true, [(&a, true), (&b, true)]);
    ui.alignment();
    ui.capture("before");

    shutdown(daemon);
    ui.expect("id:connection", "label", RETRYING);
    ui.expect("id:retained", "label", "Showing last known status.");
    assert_eq!(ui.visible("id:daemon-build"), Vec::<Value>::new());
    ui.controls(false, [(&a, false), (&b, false)]);
    ui.rows(&a, &b, "Running");
    ui.capture("offline");
    during_outage(&a);
    let daemon = start(&paths);
    let mut observer = adopted(&paths, &daemon, &a, &b, true);
    assert_ne!(observer.welcome.pid, first.welcome.pid);
    ui.builds(&observer.welcome);
    ui.rows(&a, &b, "Exited · code 7");
    one_client(&paths, ui.child.id());
    ui.controls(true, [(&a, false), (&b, true)]);
    assert_eq!(ui.window_id(), window);
    ui.capture("after");
    ui.command("appearance dark");
    ui.command("key tab");
    ui.command("resize 640 400");
    ui.command("frame");
    ui.alignment();
    ui.capture("minimum");
    ui.command("quit");
    assert!(until("debug client exit", || ui.child.try_wait().unwrap()).success());
    finish(&paths, &mut observer, &b);
}
