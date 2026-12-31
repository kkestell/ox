//! The user's own MCP servers, through a real daemon and the tool server it gives a scripted agent.

mod common;

use std::collections::BTreeMap;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdout, Command, Stdio};

use ox_protocol::{
    ApprovalMode, Decision, McpServerDraft, McpServerInfo, McpServersRequest, Paths, RequestBody,
    ResponseBody, ServerName, SessionState, Stop,
};
use rustix::process::test_kill_process;
use serde_json::{Value, json};

use common::{Agent, idle, no, pid, request, roots, scripted, session, until};

fn name(name: &str) -> ServerName {
    ServerName::try_from(name.to_owned()).unwrap()
}

/// The scripted server as `called`, with `TOKEN` set to `token`, or as it was if none.
fn probe(called: &str, token: Option<&str>) -> McpServerDraft {
    let server = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/mcp/server");
    McpServerDraft {
        name: called.into(),
        command: "sh".into(),
        args: vec![server.display().to_string()],
        env: BTreeMap::from([("TOKEN".into(), token.map(Into::into))]),
    }
}

fn save(
    paths: &Paths,
    replaces: Option<&str>,
    server: McpServerDraft,
) -> Result<Vec<McpServerInfo>, String> {
    let replaces = replaces.map(name);
    ask(paths, McpServersRequest::Save { replaces, server })
}

fn ask(paths: &Paths, body: McpServersRequest) -> Result<Vec<McpServerInfo>, String> {
    match request(paths, RequestBody::McpServers(body)) {
        ResponseBody::McpServers { servers } => Ok(servers),
        ResponseBody::Error { message } => Err(message),
        reply => panic!("unexpected reply: {reply:?}"),
    }
}

/// The tool server that the agent in `project` was last given, kept running.
struct Tools {
    server: Child,
    answers: BufReader<ChildStdout>,
}

impl Tools {
    fn start(paths: &Paths) -> Self {
        let file = paths.state().join("project/tools");
        let given: Value = serde_json::from_slice(&fs::read(file).unwrap()).unwrap();
        let args: Vec<String> = serde_json::from_value(given["args"].clone()).unwrap();
        let mut server = Command::new(given["command"].as_str().unwrap())
            .args(args)
            .current_dir(paths.state().join("project"))
            .env("HOME", paths.state())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let answers = BufReader::new(server.stdout.take().unwrap());
        Self { server, answers }
    }

    fn send(&self, message: &Value) {
        writeln!(self.server.stdin.as_ref().unwrap(), "{message}").unwrap();
    }

    fn receive(&mut self) -> Value {
        let mut line = String::new();
        self.answers.read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap()
    }

    fn ask(&mut self, method: &str, params: &Value) -> Value {
        self.send(&json!({"jsonrpc":"2.0", "id":1, "method":method, "params":params}));
        self.receive()["result"].take()
    }

    /// Introduces an agent. Gives the instructions it gets.
    fn greet(&mut self) -> String {
        let hello = json!({"protocolVersion":"2025-11-25", "capabilities":{},
            "clientInfo":{"name":"agent", "version":"1"}});
        let hello = self.ask("initialize", &hello);
        self.send(&json!({"jsonrpc":"2.0", "method":"notifications/initialized"}));
        hello["instructions"].as_str().unwrap().into()
    }

    /// Calls `tool` as the call `call_<tool>`, whose answer `receive` gives.
    fn call(&self, tool: &str, arguments: &Value) {
        self.send(&json!({"jsonrpc":"2.0", "id":7, "method":"tools/call",
            "params":{"name":tool, "arguments":arguments,
                "_meta":{"ox/callId":format!("call_{tool}")}}}));
    }

    /// The names of the tools that aren't Ox's.
    fn others(&mut self) -> Vec<String> {
        let tools = self.ask("tools/list", &json!({}))["tools"].take();
        let names = tools.as_array().unwrap().iter().map(|tool| &tool["name"]);
        let names = names.map(|name| name.as_str().unwrap().to_owned());
        names.filter(|name| name.contains("__")).collect()
    }
}

// As the end of an agent does.
impl Drop for Tools {
    fn drop(&mut self) {
        drop(self.server.stdin.take());
        self.server.wait().unwrap();
    }
}

fn text(result: &Value) -> &str {
    result["content"][0]["text"].as_str().unwrap()
}

#[test]
fn a_server_is_saved_once_it_starts_and_keeps_the_values_no_one_sees() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let refused = save(&paths, None, probe("my_server", Some("red"))).unwrap_err();
    assert!(refused.contains("hyphens"), "{refused}");
    let absent = McpServerDraft {
        command: "absent".into(),
        ..probe("probe", Some("red"))
    };
    let refused = save(&paths, None, absent).unwrap_err();
    assert!(refused.contains("absent"), "{refused}");
    let broken = paths.state().join("mcp-broken");
    fs::write(&broken, "").unwrap();
    let refused = save(&paths, None, probe("probe", Some("red"))).unwrap_err();
    assert!(refused.contains("no luck today"), "{refused}");
    fs::remove_file(&broken).unwrap();
    assert_eq!(ask(&paths, McpServersRequest::Read).unwrap(), []);

    let [saved] = &*save(&paths, None, probe("probe", Some("red"))).unwrap() else {
        panic!("expected one server")
    };
    assert_eq!((&saved.name, saved.on), (&name("probe"), true));
    assert_eq!(saved.env, ["TOKEN"]);
    let taken = save(&paths, None, probe("probe", Some("blue"))).unwrap_err();
    assert!(taken.contains("already"), "{taken}");
    save(&paths, None, probe("other", None)).unwrap_err();

    // A server keeps whether it is on, and a value not given.
    let off = McpServersRequest::Switch {
        name: name("probe"),
        on: false,
    };
    ask(&paths, off).unwrap();
    let edited = save(&paths, Some("probe"), probe("renamed", None)).unwrap();
    assert_eq!((&edited[0].name, edited[0].on), (&name("renamed"), false));
    let launch = |paths| request(paths, RequestBody::McpServers(McpServersRequest::Launch));
    let none = ResponseBody::LaunchMcpServers { servers: vec![] };
    assert_eq!(launch(&paths), none);
    let on = McpServersRequest::Switch {
        name: name("renamed"),
        on: true,
    };
    ask(&paths, on).unwrap();
    let ResponseBody::LaunchMcpServers { servers } = launch(&paths) else {
        panic!("expected the servers to launch")
    };
    assert_eq!(servers[0].env["TOKEN"], "red");
    let remove = McpServersRequest::Remove {
        name: name("renamed"),
    };
    assert_eq!(ask(&paths, remove).unwrap(), []);
}

#[test]
fn an_agent_calls_the_tools_of_a_server_that_is_on_with_leave() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    save(&paths, None, probe("probe", Some("red"))).unwrap();
    let mut agent = Agent::working(&paths, ApprovalMode::Manual);
    let mut tools = Tools::start(&paths);
    let instructions = tools.greet();
    assert!(instructions.ends_with("Say it softly."), "{instructions}");
    assert_eq!(tools.others(), ["probe__say_it", "probe__wait"]);

    // It says that it only reads, which is no proof.
    let arguments = json!({"text":"hello"});
    for (decision, failed, said) in [
        (Decision::Allow, false, "red in project"),
        (no("Hush."), true, "the user denied this call: Hush."),
    ] {
        tools.call("probe__say_it", &arguments);
        let [approval] = &*agent.asked() else {
            panic!("expected one approval")
        };
        assert_eq!(approval.tool, "probe__say_it");
        assert_eq!(approval.arguments, arguments);
        assert_eq!(agent.answer(approval, decision), ResponseBody::Accepted);
        assert_eq!(agent.asked(), []);
        let result = tools.receive()["result"].take();
        assert_eq!((&result["isError"], text(&result)), (&json!(failed), said));
    }

    // The server hears of a call whose turn the user stops.
    let yolo = RequestBody::SetApprovalMode {
        session: agent.id,
        mode: ApprovalMode::Yolo,
    };
    agent.accepted(yolo);
    tools.call("probe__wait", &json!({}));
    let made = |file: &str| {
        let file = paths.state().join(file);
        until("the server hearing of it", || file.exists().then_some(()));
    };
    made("mcp-waiting");
    tools.send(&json!({"jsonrpc":"2.0", "method":"notifications/cancelled",
        "params":{"requestId":7}}));
    made("mcp-cancelled");

    // The server ends with the agent's tool server.
    let server = fs::read_to_string(paths.state().join("mcp-pid")).unwrap();
    let server = pid(server.trim().parse().unwrap());
    test_kill_process(server).unwrap();
    drop(tools);
    test_kill_process(server).unwrap_err();
}

#[test]
fn an_agent_goes_on_without_a_server_that_fails_and_hears_why() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    save(&paths, None, probe("probe", Some("red"))).unwrap();
    fs::write(paths.state().join("mcp-broken"), "").unwrap();
    let _agent = Agent::working(&paths, ApprovalMode::Yolo);
    let mut tools = Tools::start(&paths);
    let instructions = tools.greet();
    assert!(instructions.contains("no luck today"), "{instructions}");
    assert_eq!(tools.others(), [""; 0]);
    tools.call("read", &json!({"path":"tools"}));
    assert_eq!(tools.receive()["result"]["isError"], false);
}

#[test]
fn a_change_of_the_servers_parks_an_idle_agent_and_leaves_one_at_work() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let agent = Agent::working(&paths, ApprovalMode::Yolo);
    let state = || session(&paths, "project-1").state;
    save(&paths, None, probe("probe", Some("red"))).unwrap();
    // The answer comes after the agent hears of the change.
    assert!(matches!(state(), SessionState::Working { .. }));
    common::interrupt(&paths, agent.id);
    idle(&paths, agent.id);
    assert_eq!(state(), SessionState::Ready);
    let remove = McpServersRequest::Remove {
        name: name("probe"),
    };
    ask(&paths, remove).unwrap();
    until("the agent parking", || {
        (state() == SessionState::Stopped(Stop::Parked)).then_some(())
    });
}
