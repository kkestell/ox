//! A real macOS desktop and the debug driver are required. Never run by default.

use super::*;
use serde_json::Value;
use std::process::{Child, ChildStdin, Command, Stdio};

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
            .env("GPUI_KIT_DRIVER_SIZE", "1000x720")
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

    fn expect(&mut self, selector: &str, expected: &str) {
        until(selector, || {
            self.visible(selector)
                .iter()
                .any(|e| e["label"] == expected || e["value"] == expected)
                .then_some(())
        });
    }

    fn capture(&mut self, name: &str) {
        let path = self.captures.join(format!("{name}.png"));
        self.command("frame");
        self.command(&format!("screenshot '{}'", path.display()));
        assert!(path.metadata().unwrap().len() > 0);
        println!("{}", path.display());
    }

    fn measure(&mut self, listening: &Receiver<Relay>, phase: &str) -> Relay {
        let relay = listening
            .recv_timeout(HANG)
            .expect("test hung: connecting window");
        let start = relay
            .opens
            .recv_timeout(HANG)
            .expect("test hung: opening conversation");
        until("parsed answer at the tail", || {
            if !self.visible("id:loading").is_empty() || !self.visible("id:tool-details").is_empty()
            {
                return None;
            }
            let tail = self.visible(&format!("id:item-{}", EARLIER + 4));
            (tail.first()?["bounds"]["height"].as_f64()? > 80.).then_some(())
        });
        self.command("frame");
        println!(
            "{phase}: {} wire bytes, {:?} from Open to displayed tail",
            relay.bytes.load(Ordering::Relaxed),
            start.elapsed()
        );
        self.expect("id:model", "Pi · loopback · fixture · Thinking: off");
        relay
    }
}

const EARLIER: usize = 400;

fn observe(paths: &Paths, id: i64) {
    let mut observer = Observer::new(paths);
    observer.send(8, RequestBody::OpenConversation { session: id });
    assert_eq!(observer.reply(8), ResponseBody::SnapshotEnd);
    send(paths, id, "inspect the reader");
    let mut sizes = vec![0; EARLIER + 5];
    let mut partial = 0;
    loop {
        match observer.reply(8) {
            ResponseBody::Item { item, position } => {
                sizes[position] = serde_json::to_vec(&item).unwrap().len();
                if position == EARLIER + 4 {
                    assert!(matches!(item, Item::Text {text,..} if text == PREFIX));
                    break;
                }
            }
            ResponseBody::ItemPart {
                position,
                json,
                last,
            } => {
                partial += json.len();
                if last {
                    sizes[position] = std::mem::take(&mut partial);
                }
            }
            body => panic!("unexpected {body:?}"),
        }
    }
    assert!(!sizes.contains(&0));
    println!(
        "{} items, {} serialized item bytes",
        sizes.len(),
        sizes.iter().sum::<usize>()
    );
}

#[test]
#[ignore = "opens a macOS window; run make test-client-window"]
fn macos_conversation_window() {
    let (root, paths) = roots();
    let _guard = KillHolders(paths.holders());
    let daemon = scripted(&bin_dir().join("urd"), &paths, &[]);
    let short = root.path().join("tests");
    let other = session(&paths, &short);
    story(&short, 0);
    fs::write(short.join("finish"), []).unwrap();
    let question = "inspect how the reader resumes after a restart";
    send(&paths, other, question);
    let dir = root.path().join("ur");
    let id = session(&paths, &dir);
    story(&dir, EARLIER);
    observe(&paths, id);
    let front = Paths::new(root.path().join("window"), paths.data());
    let listening = Relay::listen(&paths, &front);
    let mut ui = Driver::launch(&front);
    let relay = ui.measure(&listening, "open");
    ui.command("appearance light");
    ui.capture("light");
    ui.command(&format!("click id:disclosure within=item-{}", EARLIER + 2));
    assert_eq!(ui.visible("id:tool-details").len(), 1);
    ui.command("appearance dark");
    ui.capture("dark");
    drop(relay);
    until("offline", || {
        (!ui.visible("id:connection").is_empty()).then_some(())
    });
    assert_eq!(ui.visible("id:interrupt")[0]["disabled"], true);
    ui.capture("offline");
    let listening = Relay::listen(&paths, &front);
    let _relay = ui.measure(&listening, "reconnect");
    assert_eq!(Observer::new(&paths).welcome.pid, daemon.pid());
    fs::write(dir.join("finish"), []).unwrap();
    ui.expect("id:state", "Ready");
    ui.command("resize 720 440");
    ui.capture("minimum");
    ui.command("resize 1000 720");
    ui.command(&format!("click id:session-{other}"));
    ui.expect("id:title", question);
    ui.expect("id:state", "Ready");
    until("short answer", || {
        (ui.visible("id:item-4").first()?["bounds"]["height"].as_f64()? > 80.).then_some(())
    });
    ui.command("appearance light");
    ui.capture("short");
    ui.command("click id:new");
    until("new session menu", || {
        (!ui.visible("id:popup-menu").is_empty()).then_some(())
    });
    ui.capture("new-session");
    ui.command("key escape");
    until("closed menu", || {
        ui.visible("id:popup-menu").is_empty().then_some(())
    });
    ui.command("click id:disclosure within=item-1");
    ui.command("click id:disclosure within=item-2");
    ui.command("appearance dark");
    ui.capture("expanded");
    ui.command("type wait for review");
    ui.command("key enter");
    ui.expect("id:state", "Working");
    until("enabled interrupt", || {
        (ui.visible("id:interrupt").first()?["disabled"] != true).then_some(())
    });
    ui.command("click id:interrupt");
    ui.expect("id:outcome", "Interrupted");
    ui.expect("id:state", "Ready");
    ui.command("click id:archive");
    ui.expect("id:state", "Archived");
    ui.capture("archived");
    ui.command("click id:archived");
    until("archived list", || {
        (!ui.visible(&format!("id:session-{other}")).is_empty()).then_some(())
    });
    ui.capture("archived-list");
    until("enabled unarchive", || {
        (ui.visible("id:unarchive").first()?["disabled"] != true).then_some(())
    });
    ui.command("click id:unarchive");
    ui.expect("id:state", "Stopped");
    ui.command("quit");
    assert!(until("debug client exit", || ui.child.try_wait().unwrap()).success());
    let log = fs::read_to_string(dir.join("received")).unwrap();
    assert_eq!(log.split_once(' ').unwrap().1, "inspect the reader\n");
    let log = fs::read_to_string(short.join("received")).unwrap();
    let prompts: Vec<_> = log.lines().map(|s| s.split_once(' ').unwrap().1).collect();
    assert_eq!(prompts, [question, "wait for review"]);
    stop(&paths, id);
    clean(&paths);
}
