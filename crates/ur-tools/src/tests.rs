use std::fs::{self, Permissions};
use std::os::unix::fs::{PermissionsExt, symlink};

use tempfile::TempDir;

use super::*;

/// A session's directory, `project`, beside one it should not reach unasked, `other`.
struct Place {
    _dir: TempDir,
    project: PathBuf,
    other: PathBuf,
}

fn place() -> Place {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let [project, other] = ["project", "other"].map(|name| root.join(name));
    fs::create_dir(&project).unwrap();
    fs::create_dir(&other).unwrap();
    Place {
        _dir: dir,
        project,
        other,
    }
}

fn read(path: &str) -> ToolCall {
    lines(path, None, None)
}

fn lines(path: &str, offset: Option<usize>, limit: Option<usize>) -> ToolCall {
    ToolCall::Read {
        path: path.into(),
        offset,
        limit,
    }
}

fn write(path: &str, content: &str) -> ToolCall {
    ToolCall::Write {
        path: path.into(),
        content: content.into(),
    }
}

fn edit(path: &str, old: &str, new: &str) -> ToolCall {
    ToolCall::Edit {
        path: path.into(),
        old_string: old.into(),
        new_string: new.into(),
    }
}

fn glob(pattern: &str, path: Option<&str>) -> ToolCall {
    ToolCall::Glob {
        pattern: pattern.into(),
        path: path.map(Into::into),
    }
}

fn grep(pattern: &str, path: Option<&str>, glob: Option<&str>) -> ToolCall {
    ToolCall::Grep {
        pattern: pattern.into(),
        path: path.map(Into::into),
        glob: glob.map(Into::into),
    }
}

impl Place {
    fn plan(&self, call: ToolCall) -> Plan {
        Plan::new(call, &self.project).unwrap()
    }

    fn run(&self, call: ToolCall) -> Result<String, String> {
        let result = Tools::default().run(&self.plan(call), || false);
        result.map_err(|error| format!("{error:#}"))
    }

    fn put(&self, path: &str, contents: impl AsRef<[u8]>) {
        let path = self.project.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, contents).unwrap();
    }

    fn get(&self, path: &str) -> String {
        fs::read_to_string(self.project.join(path)).unwrap()
    }
}

#[test]
fn changes_and_paths_that_lead_outside_need_approval() {
    let place = place();
    place.put("src/a.txt", "a");
    symlink(&place.other, place.project.join("link")).unwrap();
    let asks = |call| place.plan(call).needs_approval();
    let inside = place.project.join("src/a.txt").display().to_string();
    for path in ["src/a.txt", "src/../src/a.txt", "missing/b.txt", &inside] {
        assert!(!asks(read(path)), "{path}");
    }
    let outside = place.other.join("a.txt").display().to_string();
    // A name that starts like the directory's is still another directory.
    for path in [
        "../other",
        "../project-2/a.txt",
        "link/new/a.txt",
        "/",
        &outside,
    ] {
        assert!(asks(read(path)), "{path}");
        assert!(asks(glob("*", Some(path))), "{path}");
        assert!(asks(grep("a", Some(path), None)), "{path}");
    }
    assert!(!asks(glob("*", None)) && !asks(grep("a", None, None)));
    assert!(asks(write("src/a.txt", "")) && asks(edit("src/a.txt", "a", "b")));
    let plan = place.plan(write("link/new/a.txt", ""));
    assert_eq!(plan.target(), place.other.join("new/a.txt"));

    symlink("nothing", place.project.join("dangling")).unwrap();
    Plan::new(write("dangling", ""), &place.project).unwrap_err();
    Plan::new(read("missing/../../other"), &place.project).unwrap_err();
}

#[test]
fn a_path_redirected_after_planning_is_refused() {
    let place = place();
    let link = place.project.join("link");
    fs::create_dir(&link).unwrap();
    let plan = place.plan(write("link/a.txt", "a"));
    fs::remove_dir(&link).unwrap();
    symlink(&place.other, &link).unwrap();
    let error = Tools::default().run(&plan, || false).unwrap_err();
    assert!(error.to_string().contains("lead elsewhere"), "{error}");
    assert!(!place.other.join("a.txt").exists());
}

#[test]
fn a_directory_replaced_after_planning_is_refused() {
    let place = place();
    let folder = place.project.join("folder");
    fs::create_dir(&folder).unwrap();
    place.put("folder/a.txt", "old");
    let calls = || {
        [
            read("folder/a.txt"),
            write("folder/new/b.txt", "b"),
            glob("*", Some("folder")),
            grep("n", Some("folder"), None),
        ]
    };
    let run = |plan: &Plan| Tools::default().run(plan, || false);
    let plans = calls().map(|call| place.plan(call));
    fs::rename(&folder, place.project.join("moved")).unwrap();
    fs::create_dir(&folder).unwrap();
    place.put("folder/a.txt", "new");
    for plan in &plans {
        let error = run(plan).unwrap_err().to_string();
        assert!(error.contains("folder was replaced"), "{error}");
    }
    assert!(!folder.join("new").exists());

    // Its files can change, as in an editor that saves by replacing them.
    let plan = place.plan(read("folder/a.txt"));
    place.put("folder/b.txt", "newer");
    fs::rename(folder.join("b.txt"), folder.join("a.txt")).unwrap();
    assert_eq!(run(&plan).unwrap(), "1\tnewer\n");
}

#[test]
fn a_change_cancelled_as_it_waits_for_another_never_happens() {
    let place = place();
    place.put("a.txt", "old");
    let tools = Tools::default();
    // Cancelled just as its turn to change files comes.
    let cancelled = || tools.changing.try_lock().is_err();
    for call in [write("a.txt", "new"), edit("a.txt", "old", "new")] {
        let error = tools.run(&place.plan(call), cancelled).unwrap_err();
        assert!(error.to_string().starts_with("your turn ended"), "{error}");
    }
    assert_eq!(place.get("a.txt"), "old");
}

#[test]
fn read_numbers_lines_and_says_where_to_continue() {
    let place = place();
    place.put("a.txt", "red\n\nblue");
    let run = |call| place.run(call);
    assert_eq!(run(read("a.txt")).unwrap(), "1\tred\n2\t\n3\tblue\n");
    assert_eq!(
        run(lines("a.txt", Some(2), Some(1))).unwrap(),
        "2\t\n[More lines. Continue with offset 3.]"
    );
    assert_eq!(run(lines("a.txt", Some(3), Some(1))).unwrap(), "3\tblue\n");
    let past = run(lines("a.txt", Some(4), None)).unwrap_err();
    assert_eq!(past, "there is no line 4: the file has 3");
    run(lines("a.txt", Some(0), None)).unwrap_err();
    place.put("empty", "");
    assert_eq!(run(read("empty")).unwrap(), "[The file is empty.]");
    place.put("binary", [b'a', 0xff]);
    assert!(
        run(read("binary"))
            .unwrap_err()
            .ends_with("is not UTF-8 text")
    );
    assert!(run(read(".")).unwrap_err().ends_with("is not a file"));
    run(read("missing")).unwrap_err();
}

#[test]
fn a_long_file_reads_whole_in_bounded_pages() {
    let place = place();
    let long = "é".repeat(BUDGET);
    place.put("long.txt", format!("{long}\n{}", "line\n".repeat(3000)));
    let first = place.run(read("long.txt")).unwrap();
    assert!(first.starts_with("1\té"));
    let end = "[Line 1 is too long to show whole.]\n[More lines. Continue with offset 2.]";
    assert!(first.ends_with(end));
    let mut offset = 2;
    loop {
        let page = place.run(lines("long.txt", Some(offset), None)).unwrap();
        assert!(page.len() < BUDGET + 100);
        assert!(page.starts_with(&format!("{offset}\tline\n")));
        let Some((_, next)) = page.split_once("[More lines. Continue with offset ") else {
            assert!(page.ends_with("3001\tline\n"));
            break;
        };
        offset = next.trim_end_matches(".]").parse().unwrap();
    }
}

#[test]
fn write_creates_directories_and_replaces_files_in_place() {
    let place = place();
    place.run(write("new/deep/a.txt", "one")).unwrap();
    assert_eq!(place.get("new/deep/a.txt"), "one");
    let file = place.project.join("new/deep/a.txt");
    fs::set_permissions(&file, Permissions::from_mode(0o750)).unwrap();
    symlink(&file, place.project.join("link")).unwrap();
    place.run(write("link", "two")).unwrap();
    assert_eq!(place.get("new/deep/a.txt"), "two");
    assert!(place.project.join("link").is_symlink());
    assert_eq!(file.metadata().unwrap().permissions().mode() & 0o777, 0o750);

    fs::set_permissions(&file, Permissions::from_mode(0o440)).unwrap();
    place.run(write("link", "three")).unwrap_err();
    assert_eq!(place.get("new/deep/a.txt"), "two");
    place.run(write("new", "")).unwrap_err();
    assert_eq!(
        fs::read_dir(place.project.join("new/deep"))
            .unwrap()
            .count(),
        1
    );
}

#[test]
fn a_replacement_is_private_until_it_has_the_files_permissions() {
    let place = place();
    let mode = |replaces| {
        let draft = files::draft(&place.project, replaces).unwrap();
        draft.as_file().metadata().unwrap().permissions().mode() & 0o777
    };
    assert_eq!(mode(true), 0o600);
    let plain = place.project.join("plain");
    fs::write(&plain, "").unwrap();
    assert_eq!(
        mode(false),
        plain.metadata().unwrap().permissions().mode() & 0o777
    );
}

#[test]
fn edit_replaces_only_text_that_occurs_once() {
    let place = place();
    place.put("a.txt", "aaa b é");
    let refused = |old| place.run(edit("a.txt", old, "x")).unwrap_err();
    assert_eq!(refused("c"), "old_string is not in the file");
    assert!(refused("aa").contains("more than once"));
    refused("");
    assert_eq!(place.get("a.txt"), "aaa b é");
    place.run(edit("a.txt", "b é", "$0")).unwrap();
    assert_eq!(place.get("a.txt"), "aaa $0");
    place.run(edit("missing", "a", "b")).unwrap_err();
}

#[test]
fn concurrent_edits_of_one_file_all_land() {
    let place = place();
    let names: Vec<_> = (0..16).map(|n| format!("<{n}>")).collect();
    place.put("a.txt", names.concat());
    let tools = Tools::default();
    std::thread::scope(|scope| {
        for name in &names {
            let plan = place.plan(edit("a.txt", name, "."));
            let tools = &tools;
            scope.spawn(move || tools.run(&plan, || false).unwrap());
        }
    });
    assert_eq!(place.get("a.txt"), ".".repeat(16));
}

#[test]
fn searches_skip_hidden_and_ignored_files_whatever_the_glob() {
    let place = place();
    for path in ["b.rs", "src/a.rs", "src/a.txt", "target/c.rs", ".git/d.rs"] {
        place.put(path, "let tree = 1;\nlet Tree = 2;\n");
    }
    place.put(".rgignore", "target\n");
    fs::write(place.other.join("e.rs"), "tree").unwrap();
    symlink(&place.other, place.project.join("link")).unwrap();
    let run = |call| place.run(call).unwrap();
    assert_eq!(run(glob("*.rs", None)), "b.rs\nsrc/a.rs\n");
    assert_eq!(run(glob("**", None)), "b.rs\nsrc/a.rs\nsrc/a.txt\n");
    assert_eq!(run(glob("*.txt", Some("src"))), "src/a.txt\n");
    assert_eq!(run(glob("*", Some(".git"))), ".git/d.rs\n");
    assert!(run(glob("*.md", None)).starts_with("Nothing matches."));
    place.run(glob("[", None)).unwrap_err();
    place.run(glob("*", Some("b.rs"))).unwrap_err();
    place.run(glob("*", Some("missing"))).unwrap_err();

    let expected = "b.rs:1:let tree = 1;\nsrc/a.rs:1:let tree = 1;\n";
    assert_eq!(run(grep("tree", None, Some("*.rs"))), expected);
    assert_eq!(
        run(grep("^let T", Some("b.rs"), None)),
        "b.rs:2:let Tree = 2;\n"
    );
    assert!(run(grep("shrub", None, None)).starts_with("Nothing matches."));
    place.run(grep("(", None, None)).unwrap_err();
    place.run(grep("tree", Some("missing"), None)).unwrap_err();
}

#[test]
fn search_results_are_bounded_and_say_what_is_missing() {
    let place = place();
    place.put("long.txt", format!("{}\n", "é".repeat(LINES)).repeat(100));
    let found = place.run(grep("é", None, None)).unwrap();
    assert!(found.len() < BUDGET + 100);
    assert!(found.starts_with("long.txt:1:é"));
    assert!(found.ends_with("[There is more. Narrow the search with a path or glob.]\n"));

    place.put("closed.txt", "é");
    let closed = place.project.join("closed.txt");
    fs::set_permissions(&closed, Permissions::from_mode(0o000)).unwrap();
    let refused = place.run(grep("é", Some("closed.txt"), None)).unwrap_err();
    assert!(
        refused.starts_with("nothing found, but closed.txt: "),
        "{refused}"
    );

    place.put("src/a.txt", "red");
    place.put("src/.ignore", "{a\n");
    let run = |pattern| place.run(grep(pattern, Some("src"), None)).unwrap();
    for (pattern, found) in [("red", "src/a.txt:1:red\n["), ("blue", "Nothing matches.")] {
        let told = run(pattern);
        assert!(told.starts_with(found), "{told}");
        assert!(
            told.contains("[An ignore rule was not followed: "),
            "{told}"
        );
    }

    let plan = place.plan(glob("*", None));
    Tools::default().run(&plan, || true).unwrap_err();
}

const LINES: usize = 1000;
