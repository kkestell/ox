//! A real macOS desktop and the debug driver are required. Never run by default.

use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};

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

    fn rows(&mut self, a: &Holder, b: &Holder, lines: [&str; 2], a_status: &str) {
        for (holder, output, status) in [(a, lines[0], a_status), (b, lines[1], "Running")] {
            let scope = row(holder.id().as_str());
            self.expect(&format!("id:status within={scope}"), "label", status);
            self.expect(&format!("id:tail within={scope}"), "value", output);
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

    fn alignment(&mut self) {
        let builds = self.visible("id:client-build");
        let tails = self.visible("id:tail");
        let buttons = self.visible("role:button");
        assert_eq!(builds.len(), 1);
        assert_eq!(tails.len(), 2);
        assert_eq!(buttons.len(), 3);
        for tail in tails {
            assert_eq!(tail["bounds"]["x"], builds[0]["bounds"]["x"]);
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
    let first = adopted(&paths, &daemon, &a, &b);
    let mut ui = Driver::launch(&paths);
    let window = ui.window_id();
    ui.command("appearance light");
    ui.builds(&first.welcome);
    ui.rows(&a, &b, INITIAL, "Running");
    one_client(&paths, ui.child.id());
    ui.alignment();
    ui.capture("before");

    shutdown(daemon);
    ui.expect("id:connection", "label", RETRYING);
    ui.expect(
        "id:retained",
        "label",
        "Showing last known status and output.",
    );
    assert_eq!(ui.visible("id:daemon-build"), Vec::<Value>::new());
    let buttons = ui.visible("role:button");
    assert_eq!(buttons.len(), 3);
    assert!(buttons.iter().all(|button| button["disabled"] == true));
    ui.rows(&a, &b, INITIAL, "Running");
    ui.capture("offline");
    during_outage(&a, &b);
    let daemon = start(&paths);
    let mut observer = adopted(&paths, &daemon, &a, &b);
    assert_ne!(observer.welcome.pid, first.welcome.pid);
    ui.builds(&observer.welcome);
    ui.rows(&a, &b, REPLAY, "Running");
    one_client(&paths, ui.child.id());
    after_restart(&a, &b);
    let ended = change(&mut observer);
    assert_eq!(ended.id, a.id().as_str());
    exit(&ended, ChildExit::Code(7));
    ui.rows(&a, &b, LIVE, "Exited · code 7");
    assert_eq!(ui.window_id(), window);
    ui.command("appearance dark");
    ui.command("key tab");
    ui.capture("live");
    ui.command("resize 640 400");
    ui.command("key home");
    ui.command("frame");
    ui.alignment();
    ui.capture("minimum");
    let before = ui.visible("id:tail");
    ui.command("key end");
    ui.command("frame");
    let after = ui.visible("id:tail");
    assert!(
        after.last().unwrap()["bounds"]["y"].as_f64().unwrap()
            < before.last().unwrap()["bounds"]["y"].as_f64().unwrap()
    );
    ui.capture("end");
    ui.command("quit");
    assert!(until("debug client exit", || ui.child.try_wait().unwrap()).success());
    finish(&paths, &mut observer, &b);
}
