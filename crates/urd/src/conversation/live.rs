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

struct Pi {
    child: Child,
    output: UnixStream,
    listener: TcpListener,
}

impl Drop for Pi {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Pi {
    /// Writes `command` and returns its last line.
    fn write(&mut self, command: Command) -> Value {
        let Command::Write(bytes) = command else {
            panic!("unexpected stop")
        };
        let input = self.child.stdin.as_mut().unwrap();
        input.write_all(&bytes).unwrap();
        let last = bytes.trim_ascii_end().rsplit(|&b| b == b'\n').next();
        serde_json::from_slice(last.unwrap()).unwrap()
    }

    fn prompt(&mut self, c: &mut Conversation, prompt: &str) -> (TcpStream, Value) {
        let sent = self.write(c.send(prompt).unwrap());
        assert_eq!(
            sent,
            json!({"id":sent["id"], "type":"prompt", "message":prompt})
        );
        let (stream, body) = self.request(c);
        let last = body["messages"].as_array().unwrap().last().unwrap();
        assert_eq!(last["role"], "user");
        assert_eq!(last["content"][0]["text"], prompt);
        (stream, body)
    }

    fn until<T>(&self, c: &mut Conversation, probe: impl Fn(&Conversation) -> Option<T>) -> T {
        let deadline = Instant::now() + HANG;
        let mut buf = [0; 8192];
        loop {
            if let Some(result) = probe(c) {
                return result;
            }
            assert!(
                Instant::now() < deadline,
                "test hung waiting for Pi: {:?}",
                c.session.state
            );
            match (&self.output).read(&mut buf) {
                Ok(0) => panic!("Pi exited"),
                Ok(n) => assert_eq!(c.feed(&buf[..n]), None, "{:?}", c.session.state),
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
        let mut stream = self.until(c, |_| match self.listener.accept() {
            Ok((stream, _)) => Some(stream),
            Err(e) if e.kind() == ErrorKind::WouldBlock => None,
            Err(e) => panic!("{e}"),
        });
        let body = loopback::request(&mut stream);
        assert_eq!(body["model"], "fixture");
        (stream, body)
    }
}

fn isolated(root: &Path, program: &str) -> process::Command {
    let mut cmd = process::Command::new(program);
    cmd.current_dir(root.join("project"))
        .env_clear()
        .envs(environment(root));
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
#[ignore = "requires Pi and Node"]
fn read_interrupt_follow_up() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let home = root.join("agent");
    configure(root, &home, &listener);
    let (agent, launch) = Agent::start(Harness::Pi, 1, false, &home, None);
    let version = isolated(root, launch.program).arg("--version").status();
    assert!(version.unwrap().success());

    let (output, stdout) = UnixStream::pair().unwrap();
    output.set_nonblocking(true).unwrap();
    let mut child = isolated(root, launch.program);
    for (key, value) in launch.env {
        match value {
            Some(value) => child.env(key, value),
            None => child.env_remove(key),
        };
    }
    let child = child
        .args(launch.args)
        .stdin(Stdio::piped())
        .stdout(OwnedFd::from(stdout))
        .spawn()
        .unwrap();
    let mut pi = Pi {
        child,
        output,
        listener,
    };
    let mut c = Conversation::start(agent, None, Vec::new());
    pi.write(Command::Write(launch.first));
    pi.ready(&mut c, &[]);
    assert_eq!(
        c.session.settings,
        Some(Settings {
            model: "loopback/fixture".into(),
            effort: "off".into()
        })
    );

    let prompt = "Read a.txt and b.txt.";
    let (mut stream, first) = pi.prompt(&mut c, prompt);
    let mut expected = vec![Item::User(prompt.into())];
    for (index, (path, contents)) in FILES.into_iter().enumerate() {
        assert!(!first.to_string().contains(contents));
        let arguments = json!({"path":path});
        let call = json!({"index":index, "id":format!("call_{index}"), "type":"function",
            "function":{"name":"read", "arguments":arguments.to_string()}});
        chunk(&mut stream, &json!({"tool_calls":[call]}), None);
        expected.push(Item::Tool {
            name: "read".into(),
            arguments,
            status: ToolStatus::Succeeded,
            result: vec![json!({"type":"text", "text":contents})],
        });
    }
    chunk(&mut stream, &json!({}), Some("tool_calls"));
    let (mut stream, second) = pi.request(&mut c);
    let messages = second["messages"].as_array().unwrap();
    let results: Vec<_> = messages.iter().filter(|m| m["role"] == "tool").collect();
    assert_eq!(results.len(), FILES.len());
    for (index, result) in results.iter().enumerate() {
        assert_eq!(result["tool_call_id"], format!("call_{index}"));
        assert_eq!(result["content"], FILES[index].1);
    }
    pi.prefix(&mut c, &mut stream, "Two");
    chunk(&mut stream, &json!({"content":" trees."}), Some("stop"));
    expected.extend([text("Two trees.", true), Item::Outcome(Outcome::Completed)]);
    pi.ready(&mut c, &expected);

    let (mut held, _) = pi.prompt(&mut c, "Continue");
    let work = pi.prefix(&mut c, &mut held, "Partial");
    pi.write(c.interrupt(work).unwrap());
    assert_eq!(c.session.state, State::Interrupting(work));
    expected.extend([
        Item::User("Continue".into()),
        text("Partial", false),
        Item::Outcome(Outcome::Interrupted),
    ]);
    pi.ready(&mut c, &expected);

    let follow = "How many?";
    let (mut stream, last) = pi.prompt(&mut c, follow);
    assert!(has(&last, "assistant", "Two trees."));
    chunk(&mut stream, &json!({"content":"Two."}), Some("stop"));
    expected.extend([
        Item::User(follow.into()),
        text("Two.", true),
        Item::Outcome(Outcome::Completed),
    ]);
    pi.ready(&mut c, &expected);
    for item in c.session.items {
        println!("{item:?}");
    }
}
