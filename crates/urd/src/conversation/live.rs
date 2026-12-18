use std::collections::BTreeMap;
use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::os::fd::OwnedFd;
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::process::{self, Child, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::session::{Item, Outcome, State, ToolStatus};
use super::{Agent, Command, Conversation, Harness, Settings};

#[path = "../../tests/common/loopback.rs"]
mod loopback;
use loopback::{FILES, chunk, configure, environment, has};

const HANG: Duration = Duration::from_secs(30);

struct Goose {
    child: Child,
    output: UnixStream,
    listener: TcpListener,
}

impl Drop for Goose {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Goose {
    /// Writes `command` and returns its last line.
    fn write(&self, command: Command) -> Value {
        let Command::Write(bytes) = command else {
            panic!("unexpected stop")
        };
        let mut input = self.child.stdin.as_ref().unwrap();
        input.write_all(&bytes).unwrap();
        let last = bytes.trim_ascii_end().rsplit(|&b| b == b'\n').next();
        serde_json::from_slice(last.unwrap()).unwrap()
    }

    fn prompt(&self, c: &mut Conversation, prompt: &str) -> (TcpStream, Value) {
        let sent = self.write(c.send(prompt).unwrap());
        assert_eq!(sent["method"], "session/prompt");
        assert_eq!(
            sent["params"]["prompt"],
            json!([{"type":"text", "text":prompt}])
        );
        let (stream, body) = self.request(c);
        let last = body["messages"].as_array().unwrap().last().unwrap();
        assert_eq!(last["role"], "user");
        assert!(last["content"].to_string().contains(prompt), "{body}");
        (stream, body)
    }

    fn until<T>(
        &self,
        c: &mut Conversation,
        mut probe: impl FnMut(&Conversation) -> Option<T>,
    ) -> T {
        let deadline = Instant::now() + HANG;
        let mut buf = [0; 8192];
        loop {
            if let Some(result) = probe(c) {
                return result;
            }
            assert!(
                Instant::now() < deadline,
                "test hung waiting for Goose: {:?}",
                c.session.state
            );
            match (&self.output).read(&mut buf) {
                Ok(0) => panic!("Goose exited"),
                Ok(n) => {
                    if let Some(command) = c.feed(&buf[..n]) {
                        self.write(command);
                    }
                }
                Err(e) if e.kind() == ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(10));
                }
                Err(e) => panic!("{e}"),
            }
        }
    }

    fn ready(&self, c: &mut Conversation, expected: &[Item]) {
        self.until(c, |c| (c.session.state == State::Ready).then_some(()));
        assert_eq!(c.session.items, expected);
    }

    fn prefix(&self, c: &mut Conversation, stream: &mut TcpStream, prefix: &str) -> usize {
        chunk(stream, &json!({"content":prefix}), None);
        let partial = text(prefix, false);
        self.until(c, |c| {
            (c.session.items.last() == Some(&partial)).then_some(())
        });
        let State::Working(work) = c.session.state else {
            panic!("not working")
        };
        println!("Streaming: {prefix}");
        work
    }

    fn request(&self, c: &mut Conversation) -> (TcpStream, Value) {
        let (stream, body) = self.until(c, |_| match self.listener.accept() {
            Ok((mut stream, _)) => loopback::request(&mut stream).map(|body| (stream, body)),
            Err(e) if e.kind() == ErrorKind::WouldBlock => None,
            Err(e) => panic!("{e}"),
        });
        assert_eq!(body["model"], "fixture");
        (stream, body)
    }
}

fn isolated(root: &Path, listener: &TcpListener, program: &str) -> process::Command {
    let mut cmd = process::Command::new(program);
    cmd.current_dir(root.join("project"))
        .env_clear()
        .envs(environment(root, listener));
    cmd
}

fn text(value: &str, complete: bool) -> Item {
    Item::Text {
        text: value.into(),
        thinking: false,
        complete,
    }
}

#[test]
#[ignore = "requires Goose"]
fn read_interrupt_follow_up() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    configure(root);
    let goose = Harness::Acp {
        id: "goose".into(),
        name: "Goose".into(),
        command: vec!["goose".into(), "acp".into()],
        env: BTreeMap::new(),
    };
    let project = root.join("project");
    let (agent, launch) = Agent::start(&goose, 1, None, &project, &root.join("home"), None);
    let version = isolated(root, &listener, &launch.program)
        .arg("--version")
        .status();
    assert!(version.unwrap().success());

    let (output, stdout) = UnixStream::pair().unwrap();
    output.set_nonblocking(true).unwrap();
    let child = isolated(root, &listener, &launch.program)
        .args(launch.args)
        .stdin(Stdio::piped())
        .stdout(OwnedFd::from(stdout))
        .spawn()
        .unwrap();
    let goose = Goose {
        child,
        output,
        listener,
    };
    let mut c = Conversation::start(agent, None, Vec::new());
    goose.write(Command::Write(launch.first));
    goose.ready(&mut c, &[]);
    assert_eq!(
        c.session.settings,
        Some(Settings {
            model: "fixture".into(),
            effort: "off".into()
        })
    );

    let prompt = "Read a.txt and b.txt.";
    let (mut stream, first) = goose.prompt(&mut c, prompt);
    let mut expected = vec![Item::User(prompt.into())];
    for (index, (path, contents)) in FILES.into_iter().enumerate() {
        assert!(!first.to_string().contains(contents));
        let arguments = json!({"command":format!("cat {path}")});
        let call = json!({"index":index, "id":format!("call_{index}"), "type":"function",
            "function":{"name":"shell", "arguments":arguments.to_string()}});
        chunk(&mut stream, &json!({"tool_calls":[call]}), None);
        expected.push(Item::Tool {
            name: format!("shell · cat {path}"),
            arguments,
            status: ToolStatus::Succeeded,
            result: vec![json!({"type":"text", "text":contents})],
        });
    }
    chunk(&mut stream, &json!({}), Some("tool_calls"));
    let (mut stream, second) = goose.request(&mut c);
    let messages = second["messages"].as_array().unwrap();
    let results: Vec<_> = messages.iter().filter(|m| m["role"] == "tool").collect();
    assert_eq!(results.len(), FILES.len());
    // Goose runs the calls at once and returns their results as they finish.
    for (index, (_, contents)) in FILES.into_iter().enumerate() {
        let id = format!("call_{index}");
        let result = results.iter().find(|r| r["tool_call_id"] == id.as_str());
        assert!(result.unwrap()["content"].to_string().contains(contents));
    }
    goose.prefix(&mut c, &mut stream, "Two");
    chunk(&mut stream, &json!({"content":" trees."}), Some("stop"));
    expected.extend([text("Two trees.", true), Item::Outcome(Outcome::Completed)]);
    goose.ready(&mut c, &expected);

    let (mut held, _) = goose.prompt(&mut c, "Continue");
    let work = goose.prefix(&mut c, &mut held, "Partial");
    goose.write(c.interrupt(work).unwrap());
    assert_eq!(c.session.state, State::Interrupting(work));
    expected.extend([
        Item::User("Continue".into()),
        text("Partial", false),
        Item::Outcome(Outcome::Interrupted),
    ]);
    goose.ready(&mut c, &expected);

    let follow = "How many?";
    let (mut stream, last) = goose.prompt(&mut c, follow);
    assert!(has(&last, "Two trees."));
    chunk(&mut stream, &json!({"content":"Two."}), Some("stop"));
    expected.extend([
        Item::User(follow.into()),
        text("Two.", true),
        Item::Outcome(Outcome::Completed),
    ]);
    goose.ready(&mut c, &expected);
    for item in c.session.items {
        println!("{item:?}");
    }
}
