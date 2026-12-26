//! Runs the program itself.

use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn it_answers_its_first_command() {
    let home = tempfile::tempdir().unwrap();
    let mut agent = Command::new(env!("CARGO_BIN_EXE_ox-agent"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let list = format!("{{\"List\":\"{}\"}}\n", home.path().display());
    agent
        .stdin
        .take()
        .unwrap()
        .write_all(list.as_bytes())
        .unwrap();
    let output = agent.wait_with_output().unwrap();
    assert!(output.status.success());
    // It has no account.
    let answer = String::from_utf8(output.stdout).unwrap();
    assert!(answer.starts_with("{\"Unready\":"), "{answer}");
}
