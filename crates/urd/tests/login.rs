//! Provider discovery and sign-in through the `urd login` command.

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::process::Command;

mod common;
use common::{roots, urd};

#[test]
fn discovery_and_unknown_providers_need_no_account_or_program() {
    let (_dir, paths) = roots();
    let mut login = Command::new(urd());
    login
        .env_clear()
        .env("PATH", paths.state())
        .env("UR_DATA_DIR", paths.data())
        .arg("login");
    let list = login.output().unwrap();
    assert!(list.status.success());
    let list = String::from_utf8(list.stdout).unwrap();
    let unknown = login.arg("unknown").output().unwrap();
    assert!(!unknown.status.success());
    let error = String::from_utf8(unknown.stderr).unwrap();
    assert!(error.contains("unknown"), "{error}");
    for (id, name) in [
        ("chatgpt", "ChatGPT"),
        ("opencode-go", "OpenCode Go"),
        ("openrouter", "OpenRouter"),
        ("claude", "Claude Code"),
    ] {
        let row = format!("{id} {name}");
        let mut rows = list
            .lines()
            .map(|line| line.split_whitespace().collect::<Vec<_>>().join(" "));
        assert!(rows.any(|line| line == row), "{list}");
        assert!(error.contains(id), "{error}");
    }
    assert!(!paths.data().exists());
}

#[test]
fn native_login_asks_for_the_selected_key_before_contacting_the_provider() {
    let (_dir, paths) = roots();
    for (id, name) in [("opencode-go", "OpenCode Go"), ("openrouter", "OpenRouter")] {
        let output = Command::new(urd())
            .args(["login", id])
            .env("UR_DATA_DIR", paths.data())
            .output()
            .unwrap();
        assert!(!output.status.success());
        assert_eq!(output.stdout, format!("{name} API key: ").as_bytes());
        assert!(
            String::from_utf8(output.stderr)
                .unwrap()
                .contains("no API key")
        );
    }
    assert!(paths.data().join("ur").is_dir());
    assert!(!paths.data().join("claude").exists());
}

#[test]
fn claude_login_uses_urs_account_and_reports_failure() {
    let (dir, paths) = roots();
    let claude = dir.path().join("claude");
    fs::write(
        &claude,
        r#"#!/bin/sh
set -eu
[ "$*" = 'auth login' ]
[ "$CLAUDE_CONFIG_DIR" = "$UR_DATA_DIR/claude" ]
[ -d "$CLAUDE_CONFIG_DIR" ]
[ -z "${ANTHROPIC_API_KEY-}${CLAUDE_CODE_OAUTH_TOKEN-}" ]
exit "${RESULT:-0}"
"#,
    )
    .unwrap();
    fs::set_permissions(&claude, fs::Permissions::from_mode(0o700)).unwrap();
    let mut login = Command::new(urd());
    login
        .args(["login", "claude"])
        .env_clear()
        .env("PATH", dir.path())
        .env("UR_DATA_DIR", paths.data())
        .env("CLAUDE_CONFIG_DIR", "other")
        .env("ANTHROPIC_API_KEY", "other")
        .env("CLAUDE_CODE_OAUTH_TOKEN", "other");
    assert!(login.status().unwrap().success());
    assert!(!paths.data().join("ur").exists());
    let refused = login.env("RESULT", "7").output().unwrap();
    assert!(!refused.status.success());
    assert!(
        String::from_utf8(refused.stderr)
            .unwrap()
            .contains("claude auth login")
    );
}
