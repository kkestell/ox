//! The real login agent and installed bundle, with private state for one gate run.

use std::env;
use std::ffi::OsStr;
use std::fs::{self, File};
use std::io::{self, Read, Seek};
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus};
use std::thread;
use std::time::{Duration, Instant};

use rustix::process::{Signal, getuid, kill_process};
use tempfile::TempDir;
use ur_protocol::{ClientInfo, PROTOCOL, Paths, Welcome};

use super::common::{Client, HANG, connect, pid, roots, until};
use super::{gone, loopback};

const BUILD_HANG: Duration = Duration::from_mins(20);
const AGENT: &str = "org.kkestell.ur.plist";

pub(super) struct Installation {
    pub urd: Welcome,
    pub client: ClientInfo,
}

pub(super) struct Fixture {
    root: TempDir,
    pub paths: Paths,
    /// Root of the isolated Pi environment the login agent runs with.
    pub pi: Option<PathBuf>,
    ordinary: PathBuf,
    _lock: File,
}

fn workspace() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn installed() -> PathBuf {
    env::home_dir().unwrap().join("Applications/Ur.app")
}

fn make() -> Command {
    let mut command = Command::new("make");
    command.current_dir(workspace());
    command
}

// Never block a build on a full pipe while waiting for it to exit.
fn capture(command: &mut Command, timeout: Duration) -> (ExitStatus, String) {
    let mut output = tempfile::tempfile().unwrap();
    let mut child = command.stdout(output.try_clone().unwrap()).spawn().unwrap();
    let deadline = Instant::now() + timeout;
    let status = loop {
        if let Some(status) = child.try_wait().unwrap() {
            break status;
        }
        if Instant::now() >= deadline {
            end_tree(&mut child);
            panic!("test hung: {command:?}");
        }
        thread::sleep(Duration::from_millis(20));
    };
    output.rewind().unwrap();
    let mut text = String::new();
    output.read_to_string(&mut text).unwrap();
    (status, text)
}

/// Ends a command and every process it started, so none can change the
/// installation while it is restored. The tree stays in the terminal's process
/// group, where Ctrl-C reaches all of it.
fn end_tree(child: &mut Child) {
    let mut pending = vec![child.id()];
    let mut stopped = Vec::new();
    // A stopped process can't start another, so the walk sees every descendant.
    while let Some(raw) = pending.pop() {
        let _ = kill_process(pid(raw), Signal::STOP);
        stopped.push(raw);
        let children = Command::new("pgrep")
            .args(["-P", &raw.to_string()])
            .output()
            .unwrap();
        let children = String::from_utf8(children.stdout).unwrap();
        pending.extend(
            children
                .split_whitespace()
                .map(|p| p.parse::<u32>().unwrap()),
        );
    }
    for raw in stopped {
        let _ = kill_process(pid(raw), Signal::KILL);
    }
    let _ = child.wait();
}

#[test]
fn ending_a_hung_command_ends_its_descendants() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("grandchild");
    // Keep stopped descendants out of the test runner's job-control group.
    let mut child = Command::new("sh")
        .process_group(0)
        .args([
            "-c",
            "trap '' HUP; sleep 600 & echo $! > \"$0.new\" && mv \"$0.new\" \"$0\"; wait",
        ])
        .arg(&file)
        .spawn()
        .unwrap();
    let grandchild: u32 = until("waiting for the grandchild to start", || {
        fs::read_to_string(&file).ok()?.trim().parse().ok()
    });
    end_tree(&mut child);
    until("waiting for the grandchild to end", || {
        gone(grandchild).then_some(())
    });
}

fn checked(command: &mut Command) -> String {
    let (status, output) = capture(command, HANG);
    assert!(status.success(), "{command:?}: {status}\n{output}");
    output
}

fn launchd_job() -> Option<String> {
    let job = format!("gui/{}/org.kkestell.ur", getuid().as_raw());
    let (status, output) = capture(Command::new("launchctl").args(["print", &job]), HANG);
    match status.code() {
        Some(0) => Some(output),
        Some(113) => None,
        _ => panic!("launchctl print {job}: {status}\n{output}"),
    }
}

fn absent(paths: &Paths) -> bool {
    match UnixStream::connect(paths.socket()) {
        Ok(_) => false,
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
            ) =>
        {
            true
        }
        Err(e) => panic!("probing {}: {e}", paths.socket().display()),
    }
}

fn verify(bundle: &Path) {
    assert!(!bundle.is_symlink());
    let id = checked(
        Command::new("/usr/bin/plutil")
            .args(["-extract", "CFBundleIdentifier", "raw"])
            .arg(bundle.join("Contents/Info.plist")),
    );
    assert_eq!(id.trim(), "org.kkestell.ur");
    checked(
        Command::new("codesign")
            .args(["--verify", "--deep", "--strict"])
            .arg(bundle),
    );
}

fn ticker_version(bundle: &Path) -> String {
    let version = checked(Command::new(bundle.join("Contents/MacOS/ur-ticker")).arg("--version"));
    let id = version
        .strip_prefix("ur-ticker ")
        .unwrap()
        .strip_suffix('\n')
        .unwrap();
    assert!(!id.is_empty() && id != "dev" && !id.contains(char::is_whitespace));
    id.into()
}

// BundleProgram can give ps a relative path. Check the mapped executable instead.
pub(super) fn assert_mapped(pid: u32, name: &str) {
    let mapped = checked(Command::new("/usr/sbin/lsof").args([
        "-a",
        "-p",
        &pid.to_string(),
        "-d",
        "txt",
        "-Fn",
    ]));
    let path = installed().join("Contents/MacOS").join(name);
    let expected = format!("n{}", path.display());
    assert!(
        mapped.lines().any(|line| line == expected),
        "{pid} does not map {}\n{mapped}",
        path.display()
    );
}

fn assert_installed_urd(urd: &Welcome, expected: &str) {
    assert_eq!(urd.protocol, PROTOCOL);
    assert_eq!(urd.build, expected);
    let job = launchd_job().expect("missing launch agent");
    let pid = format!("pid = {}", urd.pid);
    assert!(
        job.lines().any(|line| line.trim() == pid),
        "{urd:?} is not launchd's urd\n{job}"
    );
    assert_mapped(urd.pid, "urd");
}

fn installed_client(paths: &Paths, urd: &Welcome) -> ClientInfo {
    let mut observer = Client::named(paths, "upgrade");
    assert_eq!(&observer.welcome, urd);
    let deadline = Instant::now() + HANG;
    loop {
        let clients = observer.list_clients();
        let mut windows = clients.iter().filter(|client| client.name == "ur");
        if let Some(client) = windows.next() {
            assert!(windows.next().is_none(), "multiple clients: {clients:?}");
            assert_eq!(client.build, urd.build, "{clients:?}");
            assert_mapped(client.pid, "ur");
            return client.clone();
        }
        assert!(
            Instant::now() < deadline,
            "test hung: waiting for ur on {urd:?}: {clients:?}"
        );
        thread::sleep(Duration::from_millis(20));
    }
}

impl Installation {
    fn observe(paths: &Paths, expected: &str) -> Self {
        let urd = Client::named(paths, "upgrade").welcome;
        assert_installed_urd(&urd, expected);
        verify(&installed());
        assert_eq!(ticker_version(&installed()), expected);
        assert!(
            !installed()
                .with_file_name(".Ur.staged")
                .try_exists()
                .unwrap()
        );
        assert!(!paths.state().join("spike").try_exists().unwrap());
        let client = installed_client(paths, &urd);
        println!("{expected}: urd {}, ur {}", urd.pid, client.pid);
        Self { urd, client }
    }

    /// Checks that this installation replaced all of `previous`.
    pub(super) fn replaces(self, previous: &Self) -> Self {
        assert_ne!(self.urd.pid, previous.urd.pid);
        assert_ne!(self.client.pid, previous.client.pid);
        assert!(
            gone(previous.urd.pid) && gone(previous.client.pid),
            "old installation still running"
        );
        self
    }

    pub(super) fn recheck(&self, paths: &Paths) {
        assert_installed_urd(&self.urd, &self.urd.build);
        assert_eq!(installed_client(paths, &self.urd), self.client);
    }
}

fn test_plists(dir: &Path, paths: &Paths, pi: Option<&Path>) {
    fs::create_dir(dir).unwrap();
    let app = serde_json::json!({"UR_STATE_DIR": paths.state(), "UR_DATA_DIR": paths.data()});
    let mut agent = app.clone();
    for (key, value) in pi.map(loopback::environment).into_iter().flatten() {
        agent[key] = value.to_str().unwrap().into();
    }
    for (name, key, environment) in [
        ("Info.plist", "LSEnvironment", app),
        (AGENT, "EnvironmentVariables", agent),
    ] {
        let copy = dir.join(name);
        checked(
            Command::new("/usr/bin/plutil")
                .args(["-insert", key, "-json", &environment.to_string(), "-o"])
                .arg(&copy)
                .arg(workspace().join("macos").join(name)),
        );
        checked(Command::new("/usr/bin/plutil").arg("-lint").arg(copy));
    }
}

impl Fixture {
    pub(super) fn prepare(pi: bool) -> Self {
        for key in ["UR_STATE_DIR", "UR_DATA_DIR"] {
            assert!(
                env::var_os(key).is_none_or(|v| v.is_empty()),
                "unset {key} first"
            );
        }
        let default = Paths::from_env().unwrap();
        fs::create_dir_all(installed().parent().unwrap()).unwrap();
        let lock = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(installed().with_file_name(".Ur.upgrade.lock"))
            .unwrap();
        lock.try_lock()
            .expect("another live upgrade test is running");
        let (root, paths) = roots();
        // Another make can rebuild target/bundle before its test reaches our lock.
        let source = workspace().join(env::var_os("UR_RECOVERY_BUNDLE").expect("run via make"));
        let ordinary = root.path().join("recovery/Ur.app");
        checked(Command::new("/usr/bin/ditto").arg(source).arg(&ordinary));
        verify(&ordinary);
        for path in ["Info.plist", "Library/LaunchAgents/org.kkestell.ur.plist"] {
            let plist = ordinary.join("Contents").join(path);
            assert_eq!(
                fs::read(&plist).unwrap(),
                fs::read(workspace().join("macos").join(plist.file_name().unwrap())).unwrap(),
                "recovery requires ordinary plists"
            );
        }
        ticker_version(&ordinary);
        let pi = pi.then(|| root.path().join("pi"));
        test_plists(&root.path().join("macos"), &paths, pi.as_deref());
        if installed().try_exists().unwrap() {
            verify(&installed());
        }
        if absent(&default) {
            assert!(
                launchd_job().is_none(),
                "loaded agent without ordinary daemon"
            );
        } else {
            let urd = Client::named(&default, "upgrade").welcome;
            assert_installed_urd(&urd, &urd.build);
        }
        let holders = ur_hold::list(&default.holders()).unwrap();
        assert!(
            holders.published.is_empty() && holders.starting.is_empty(),
            "user holders: {holders:?}"
        );
        // Holders outlive an interrupted test. Their arguments contain the private root.
        println!(
            "Recovery: \"{}/Contents/MacOS/ur\" install && pkill -f {}/",
            ordinary.display(),
            root.path().display()
        );
        Self {
            root,
            paths,
            pi,
            ordinary,
            _lock: lock,
        }
    }

    pub(super) fn first_install(&self, seed_flags: Option<&OsStr>) -> Installation {
        if installed().try_exists().unwrap() {
            checked(make().arg("uninstall"));
        }
        let default = Paths::from_env().unwrap();
        until("waiting for uninstall", || {
            (launchd_job().is_none() && !installed().try_exists().unwrap() && absent(&default))
                .then_some(())
        });
        assert!(!self.paths.database().try_exists().unwrap());
        assert!(!self.paths.socket().try_exists().unwrap());
        self.install(seed_flags)
    }

    /// Kills `urd` and waits for launchd to start it again.
    pub(super) fn relaunch(&self, previous: &Installation) {
        kill_process(pid(previous.urd.pid), Signal::KILL).unwrap();
        let next = until("waiting for launchd to start urd again", || {
            connect(&self.paths, "upgrade")
                .ok()
                .filter(|next| next.urd().pid != previous.urd.pid)
        });
        assert_installed_urd(next.urd(), &previous.urd.build);
    }

    fn run_make(&self, target: &str, flags: Option<&OsStr>) -> String {
        let mut command = make();
        let root = self.root.path();
        command
            .arg(target)
            .arg(format!("MACOS_DIR={}/macos", root.display()))
            .arg(format!("BUNDLE={}", self.bundle().display()))
            .env("UR_STATE_DIR", self.paths.state())
            .env("UR_DATA_DIR", self.paths.data());
        if let Some(flags) = flags {
            command
                .env_remove("CARGO_ENCODED_RUSTFLAGS")
                .env("RUSTFLAGS", flags);
        }
        let (status, output) = capture(&mut command, BUILD_HANG);
        assert!(status.success(), "make {target}: {status}\n{output}");
        output
    }

    fn bundle(&self) -> PathBuf {
        self.root.path().join("bundle/Ur.app")
    }

    pub(super) fn install(&self, flags: Option<&OsStr>) -> Installation {
        let output = self.run_make("install", flags);
        let mut ids = output
            .lines()
            .filter_map(|line| line.strip_prefix("Installed Ur build: "));
        let expected = ids.next().expect("make did not report a build");
        assert!(!expected.is_empty() && expected != "dev" && ids.next().is_none());
        Installation::observe(&self.paths, expected)
    }

    /// Builds a bundle for `place` and returns its build ID.
    pub(super) fn build(&self) -> String {
        self.run_make("bundle", None);
        ticker_version(&self.bundle())
    }

    /// Installs the bundle from `build`, without building while sessions wait.
    pub(super) fn place(&self, expected: &str) -> Installation {
        checked(
            Command::new(self.bundle().join("Contents/MacOS/ur"))
                .arg("install")
                .env("UR_STATE_DIR", self.paths.state())
                .env("UR_DATA_DIR", self.paths.data()),
        );
        Installation::observe(&self.paths, expected)
    }

    pub(super) fn restore(&self) {
        let expected = ticker_version(&self.ordinary);
        checked(
            Command::new(self.ordinary.join("Contents/MacOS/ur"))
                .arg("install")
                .env_remove("UR_STATE_DIR")
                .env_remove("UR_DATA_DIR"),
        );
        Installation::observe(&Paths::from_env().unwrap(), &expected);
        assert!(absent(&self.paths), "test daemon still serving");
    }

    pub(super) fn diagnose() {
        eprintln!(
            "launchd: {}",
            launchd_job().as_deref().unwrap_or("not loaded")
        );
    }

    pub(super) fn retain(self) {
        eprintln!("Recovery failed; kept {}", self.root.keep().display());
        Self::diagnose();
    }
}
