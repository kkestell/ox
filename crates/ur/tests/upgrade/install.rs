//! The real login agent and installed bundle, with private state for one gate run.

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use rustix::process::{Signal, kill_process};
use tempfile::TempDir;
use ur_protocol::{ClientInfo, Paths, Welcome};

use super::common::{Client, connect, pid, roots, until};
use super::{gone, loopback};

pub(super) struct Installation {
    pub urd: Welcome,
    client: ClientInfo,
}

pub(super) struct Fixture {
    root: TempDir,
    pub paths: Paths,
    /// Root of the isolated Pi environment the login agent runs with.
    pub pi: Option<PathBuf>,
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
    /// The `urd` serving `paths` and its window.
    fn observe(paths: &Paths) -> Self {
        let mut observer = Client::named(paths, "upgrade");
        let client = until("waiting for the window", || {
            let clients = observer.list_clients();
            clients.into_iter().find(|client| client.name == "ur")
        });
        assert_eq!(client.build, observer.welcome.build);
        Self {
            urd: observer.welcome,
            client,
        }
    }

    /// Checks that this installation replaced all of `previous`.
    pub(super) fn replaces(self, previous: &Self) -> Self {
        assert!(
            gone(previous.urd.pid) && gone(previous.client.pid),
            "old installation still running"
        );
        self
    }
}

/// Plists that point the window and `urd` at the fixture's state.
fn test_plists(dir: &Path, paths: &Paths, pi: Option<&Path>) {
    fs::create_dir(dir).unwrap();
    let app = serde_json::json!({"UR_STATE_DIR": paths.state(), "UR_DATA_DIR": paths.data()});
    let mut agent = app.clone();
    for (key, value) in pi.map(loopback::environment).into_iter().flatten() {
        agent[key] = value.to_str().unwrap().into();
    }
    for (name, key, environment) in [
        ("Info.plist", "LSEnvironment", app),
        ("org.kkestell.ur.plist", "EnvironmentVariables", agent),
    ] {
        checked(
            Command::new("/usr/bin/plutil")
                .args(["-insert", key, "-json", &environment.to_string(), "-o"])
                .arg(dir.join(name))
                .arg(workspace().join("macos").join(name)),
        );
    }
}

impl Fixture {
    pub(super) fn prepare(pi: bool) -> Self {
        let (root, paths) = roots();
        let ordinary = workspace().join(env::var_os("UR_RECOVERY_BUNDLE").expect("run via make"));
        let pi = pi.then(|| root.path().join("pi"));
        test_plists(&root.path().join("macos"), &paths, pi.as_deref());
        println!(
            "Recovery: \"{}/Contents/MacOS/ur\" install",
            ordinary.display()
        );
        Self {
            root,
            paths,
            pi,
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
