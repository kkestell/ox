//! The real login agent and installed bundle, with private state for one gate run.

use std::env;
use std::fs;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::Command;

use rustix::process::{Signal, kill_process};
use tempfile::TempDir;
use ur_protocol::{Paths, Welcome};

use super::common::{Client, connect, pid, roots, until};
use super::{gone, loopback};

pub(super) struct Installation {
    pub urd: Welcome,
}

pub(super) struct Fixture {
    root: TempDir,
    pub paths: Paths,
    /// Root of the isolated Goose environment the login agent runs with, and its provider.
    pub goose: Option<(PathBuf, TcpListener)>,
    ordinary: PathBuf,
}

fn workspace() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn checked(command: &mut Command) {
    let output = command.output().unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        output.status.success(),
        "{command:?}: {}\n{stdout}{stderr}",
        output.status
    );
}

impl Installation {
    /// The `urd` serving `paths`.
    fn observe(paths: &Paths) -> Self {
        Self {
            urd: Client::named(paths, "upgrade").welcome,
        }
    }

    /// Checks that this installation replaced `previous`.
    pub(super) fn replaces(self, previous: &Self) -> Self {
        assert!(gone(previous.urd.pid), "old installation still running");
        self
    }
}

/// Plists that point `urd` at the fixture's state.
fn test_plists(dir: &Path, paths: &Paths, goose: Option<&(PathBuf, TcpListener)>) {
    fs::create_dir(dir).unwrap();
    let source = workspace().join("macos");
    fs::copy(source.join("Info.plist"), dir.join("Info.plist")).unwrap();
    let mut agent = serde_json::json!({"UR_STATE_DIR": paths.state(), "UR_DATA_DIR": paths.data()});
    let environment = goose.map(|(root, listener)| loopback::environment(root, listener));
    for (key, value) in environment.into_iter().flatten() {
        agent[key] = value.to_str().unwrap().into();
    }
    let plist = "org.kkestell.ur.plist";
    checked(
        Command::new("/usr/bin/plutil")
            .args(["-insert", "EnvironmentVariables", "-json"])
            .args([&agent.to_string(), "-o"])
            .arg(dir.join(plist))
            .arg(source.join(plist)),
    );
}

impl Fixture {
    pub(super) fn prepare(goose: bool) -> Self {
        let (root, paths) = roots();
        let ordinary = workspace().join(env::var_os("UR_RECOVERY_BUNDLE").expect("run via make"));
        let goose = goose.then(|| {
            let goose = root.path().join("goose");
            loopback::configure(&goose);
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            listener.set_nonblocking(true).unwrap();
            (goose, listener)
        });
        test_plists(&root.path().join("macos"), &paths, goose.as_ref());
        println!(
            "Recovery: \"{}/Contents/MacOS/ur\" install",
            ordinary.display()
        );
        Self {
            root,
            paths,
            goose,
            ordinary,
        }
    }

    pub(super) fn first_install(&self) -> Installation {
        self.run_make(&["install"]);
        Installation::observe(&self.paths)
    }

    /// Kills `urd` and waits for launchd to start it again.
    pub(super) fn relaunch(&self, previous: &Installation) {
        kill_process(pid(previous.urd.pid), Signal::KILL).unwrap();
        let next = until("waiting for launchd to start urd again", || {
            connect(&self.paths, "upgrade")
                .ok()
                .filter(|next| next.urd().pid != previous.urd.pid)
        });
        assert_eq!(next.urd().build, previous.urd.build);
    }

    fn run_make(&self, args: &[&str]) {
        let root = self.root.path();
        checked(
            Command::new("make")
                .current_dir(workspace())
                .args(args)
                .arg(format!("MACOS_DIR={}/macos", root.display()))
                .arg(format!("BUNDLE={}", self.bundle().display()))
                .env("UR_STATE_DIR", self.paths.state())
                .env("UR_DATA_DIR", self.paths.data()),
        );
    }

    fn bundle(&self) -> PathBuf {
        self.root.path().join("bundle/Ur.app")
    }

    /// Builds a bundle for `place` and returns its build ID.
    pub(super) fn build(&self) -> String {
        let root = self.root.path().file_name().unwrap().to_str().unwrap();
        let id = format!("test-{root}");
        self.run_make(&["bundle", &format!("BUILD_ID={id}")]);
        id
    }

    /// Installs the bundle from `build`, without building while sessions wait.
    pub(super) fn place(&self, expected: &str) -> Installation {
        checked(
            Command::new(self.bundle().join("Contents/MacOS/ur"))
                .arg("install")
                .env("UR_STATE_DIR", self.paths.state())
                .env("UR_DATA_DIR", self.paths.data()),
        );
        let installation = Installation::observe(&self.paths);
        assert_eq!(installation.urd.build, expected);
        installation
    }

    pub(super) fn restore(&self) {
        checked(
            Command::new(self.ordinary.join("Contents/MacOS/ur"))
                .arg("install")
                .env_remove("UR_STATE_DIR")
                .env_remove("UR_DATA_DIR"),
        );
    }
}
