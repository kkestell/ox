use std::fs::{self, File, Permissions};
use std::os::unix::fs::{PermissionsExt, symlink};

use ox_protocol::{Attachments, ImageType};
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

fn show(path: &str) -> ToolCall {
    ToolCall::ShowImage {
        path: path.into(),
        caption: "Red".into(),
    }
}

/// Carries out `plan`, naming an image by its contents.
fn run(tools: &Tools, plan: &Plan, cancelled: impl Fn() -> bool) -> Result<Output> {
    tools.run(plan, cancelled, |image| {
        Ok(Image {
            id: image.base64.clone(),
            media_type: image.media_type,
        })
    })
}

impl Place {
    fn plan(&self, call: ToolCall) -> Plan {
        Plan::new(call, &self.project).unwrap()
    }

    fn run(&self, call: ToolCall) -> Result<Output, String> {
        let result = run(&Tools::default(), &self.plan(call), || false);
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

/// What a search found, as the agent reads it, and whether there is more.
fn found(output: Output) -> (Vec<String>, bool) {
    match output {
        Output::Files { paths, more, .. } => (paths, more),
        Output::Matches { matches, more, .. } => {
            let rows = matches.iter();
            let rows = rows.map(|found| format!("{}:{}:{}", found.path, found.line, found.text));
            (rows.collect(), more)
        }
        output => panic!("not a search: {output:?}"),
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
        assert!(asks(show(path)), "{path}");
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
fn a_change_cancelled_as_it_waits_for_another_never_happens() {
    let place = place();
    place.put("a.txt", "old");
    let tools = Tools::default();
    // Cancelled just as its turn to change files comes.
    let cancelled = || tools.changing.try_lock().is_err();
    for call in [write("a.txt", "new"), edit("a.txt", "old", "new")] {
        let error = run(&tools, &place.plan(call), cancelled).unwrap_err();
        assert!(error.to_string().starts_with("your turn ended"), "{error}");
    }
    assert_eq!(place.get("a.txt"), "old");
}

#[test]
fn read_numbers_lines_and_says_where_to_continue() {
    let place = place();
    place.put("a.txt", "red\n\nblue");
    let run = |call| place.run(call);
    let shown = |first, lines: &[&str], next| {
        let lines = lines.iter().copied().map(Into::into).collect();
        let cut = false;
        Ok(Output::Read {
            first,
            lines,
            cut,
            next,
        })
    };
    assert_eq!(run(read("a.txt")), shown(1, &["red", "", "blue"], None));
    assert_eq!(
        run(lines("a.txt", Some(2), Some(1))),
        shown(2, &[""], Some(3))
    );
    assert_eq!(
        run(lines("a.txt", Some(3), Some(1))),
        shown(3, &["blue"], None)
    );
    let past = run(lines("a.txt", Some(4), None)).unwrap_err();
    assert_eq!(past, "there is no line 4: the file has 3");
    run(lines("a.txt", Some(0), None)).unwrap_err();
    place.put("empty", "");
    assert_eq!(run(read("empty")), shown(1, &[], None));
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
    let page = |offset| match place.run(lines("long.txt", Some(offset), None)) {
        Ok(Output::Read {
            first,
            lines,
            cut,
            next,
        }) => {
            assert_eq!(first, offset);
            assert!(lines.concat().len() <= BUDGET);
            (lines, cut, next)
        }
        result => panic!("{result:?}"),
    };
    let (first, cut, mut next) = page(1);
    assert!(first.len() == 1 && first[0].starts_with('é') && cut);
    let mut read = 1;
    while let Some(offset) = next {
        assert_eq!(offset, read + 1);
        let (lines, cut, after) = page(offset);
        assert!(!cut && lines.iter().all(|line| line == "line"));
        read += lines.len();
        next = after;
    }
    assert_eq!(read, 3001);
}

#[test]
fn write_creates_directories_and_replaces_files_in_place() {
    let place = place();
    let created = |output| matches!(output, Output::Written { created: true, .. });
    assert!(created(place.run(write("new/deep/a.txt", "one")).unwrap()));
    assert_eq!(place.get("new/deep/a.txt"), "one");
    let file = place.project.join("new/deep/a.txt");
    fs::set_permissions(&file, Permissions::from_mode(0o750)).unwrap();
    symlink(&file, place.project.join("link")).unwrap();
    assert!(!created(place.run(write("link", "two")).unwrap()));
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
fn an_edit_shows_the_whole_lines_it_changed() {
    let place = place();
    place.put("a.txt", "one\ntwo three\nfour five\nsix\n");
    let shown = |old, new| match place.run(edit("a.txt", old, new)).unwrap() {
        Output::Edited {
            line,
            before,
            after,
            ..
        } => (line, before, after),
        output => panic!("{output:?}"),
    };
    let expected = (2, "two three\nfour five".into(), "two 3\n4 five".into());
    assert_eq!(shown("three\nfour", "3\n4"), expected);
    // Without its newline, the text would join the next line, which shows too.
    assert_eq!(shown("one\n", ""), (1, "one\ntwo 3".into(), "two 3".into()));
    assert_eq!(shown("six\n", "6"), (3, "six\n".into(), "6".into()));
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
            scope.spawn(move || run(tools, &plan, || false).unwrap());
        }
    });
    assert_eq!(place.get("a.txt"), ".".repeat(16));
}

#[test]
fn only_an_image_of_a_size_prompts_take_is_read_or_shown() {
    let place = place();
    let png = b"\x89PNG\r\n\x1a\n";
    place.put("red", png);
    let image = || Image {
        id: "iVBORw0KGgo=".into(),
        media_type: ImageType::Png,
    };
    let caption = "Red".into();
    let shown = Output::Shown {
        image: image(),
        caption,
    };
    assert_eq!(place.run(show("red")).unwrap(), shown);
    let viewed = Output::Viewed {
        path: place.project.join("red").display().to_string(),
        image: image(),
    };
    assert_eq!(place.run(read("red")).unwrap(), viewed);

    place.put("red.png", "red");
    let refused = place.run(show("red.png")).unwrap_err();
    assert!(refused.contains("is not a PNG"), "{refused}");
    place.put("large.png", png);
    let large = File::options()
        .write(true)
        .open(place.project.join("large.png"));
    let most = Attachments::LIMIT as u64;
    large.unwrap().set_len(most + 1).unwrap();
    for call in [show("large.png"), read("large.png")] {
        let refused = place.run(call).unwrap_err();
        let why = "too large: an image can have 10 MiB";
        assert!(refused.contains(why), "{refused}");
    }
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
    let run = |call| found(place.run(call).unwrap()).0;
    assert_eq!(run(glob("*.rs", None)), ["b.rs", "src/a.rs"]);
    assert_eq!(run(glob("**", None)), ["b.rs", "src/a.rs", "src/a.txt"]);
    assert_eq!(run(glob("*.txt", Some("src"))), ["src/a.txt"]);
    assert_eq!(run(glob("*", Some(".git"))), [".git/d.rs"]);
    assert_eq!(run(glob("*.md", None)), Vec::<String>::new());
    place.run(glob("[", None)).unwrap_err();
    place.run(glob("*", Some("b.rs"))).unwrap_err();
    place.run(glob("*", Some("missing"))).unwrap_err();

    let expected = ["b.rs:1:let tree = 1;", "src/a.rs:1:let tree = 1;"];
    assert_eq!(run(grep("tree", None, Some("*.rs"))), expected);
    assert_eq!(
        run(grep("^let T", Some("b.rs"), None)),
        ["b.rs:2:let Tree = 2;"]
    );
    assert_eq!(run(grep("shrub", None, None)), Vec::<String>::new());
    place.run(grep("(", None, None)).unwrap_err();
    place.run(grep("tree", Some("missing"), None)).unwrap_err();
}

#[test]
fn search_results_are_bounded_and_say_what_is_missing() {
    let place = place();
    place.put("long.txt", format!("{}\n", "é".repeat(LINES)).repeat(100));
    let (rows, more) = found(place.run(grep("é", None, None)).unwrap());
    assert!(rows.concat().len() <= BUDGET && more);
    assert!(rows[0].starts_with("long.txt:1:é") && rows[0].ends_with('…'));

    place.put("closed.txt", "é");
    let closed = place.project.join("closed.txt");
    fs::set_permissions(&closed, Permissions::from_mode(0o000)).unwrap();
    let refused = place.run(grep("é", Some("closed.txt"), None)).unwrap_err();
    assert!(
        refused.starts_with("nothing found, but closed.txt: "),
        "{refused}"
    );

    let plan = place.plan(glob("*", None));
    run(&Tools::default(), &plan, || true).unwrap_err();
}

const LINES: usize = 1000;

#[test]
fn a_folder_lists_all_that_a_user_browses_to() {
    let place = place();
    for path in ["src/a.rs", "target/b", ".git/c", ".DS_Store", ".gitignore"] {
        place.put(path, "target\n");
    }
    symlink(&place.other, place.project.join("link")).unwrap();
    symlink("nothing", place.project.join("broken")).unwrap();
    let entries = list_folder(&place.project).unwrap().into_iter();
    let mut entries: Vec<_> = entries.map(|entry| (entry.name, entry.folder)).collect();
    entries.sort();
    let expected = [
        (".gitignore", false),
        ("broken", false),
        ("link", true),
        ("src", true),
        ("target", true),
    ];
    assert_eq!(
        entries,
        expected.map(|(name, folder)| (name.into(), folder))
    );
    list_folder(&place.project.join("missing")).unwrap_err();
}

#[test]
fn a_path_names_the_file_it_leads_to_or_the_only_one_it_ends() {
    let place = place();
    for path in [
        "a.rs",
        "src/a.rs",
        "src/b.rs",
        "web/src",
        ".ox/c.md",
        "target/d.rs",
    ] {
        place.put(path, "target\n");
    }
    place.put(".gitignore", "target\n");
    place.put(".ignore", "target\n");
    fs::write(place.other.join("e.rs"), "").unwrap();
    let file = |path: &str| Some(place.project.join(path).display().to_string());
    let outside = place.other.join("e.rs").display().to_string();
    let expected = [
        ("a.rs", file("a.rs")),
        ("./src/../src/a.rs", file("src/a.rs")),
        ("b.rs", file("src/b.rs")),
        ("./b.rs", file("src/b.rs")),
        ("c.md", file(".ox/c.md")),
        (outside.as_str(), Some(outside.clone())),
        ("target/d.rs", file("target/d.rs")),
        // Ignored, a folder, part of a name and nothing.
        ("d.rs", None),
        ("src", None),
        (".rs", None),
        ("/b.rs", None),
        ("", None),
    ];
    let paths = expected.each_ref().map(|(path, _)| String::from(*path));
    let files = expected.map(|(_, file)| file);
    assert_eq!(find_files(&place.project, &paths), files);

    place.put("web/b.rs", "");
    assert_eq!(find_files(&place.project, &["b.rs".into()]), [None]);
}

#[test]
fn a_file_reads_whole_as_text_or_an_image() {
    let place = place();
    let read = |path: &str| {
        let contents = read_file(&place.project.join(path));
        contents.map_err(|error| format!("{error:#}"))
    };
    let long = "red\n".repeat(1 << 18);
    place.put("a.txt", &long);
    assert_eq!(read("a.txt"), Ok(Contents::Text(long.clone())));
    place.put("a.txt", long + "\n");
    let refused = read("a.txt").unwrap_err();
    assert!(
        refused.ends_with("too large: text can have 1 MiB"),
        "{refused}"
    );
    place.put("a.png", b"\x89PNG\r\n\x1a\n");
    let image = ImageData {
        media_type: ImageType::Png,
        base64: "iVBORw0KGgo=".into(),
    };
    assert_eq!(read("a.png"), Ok(Contents::Image(image)));
    for binary in [&b"red\0"[..], b"\xff"] {
        place.put("a.bin", binary);
        assert!(read("a.bin").unwrap_err().ends_with("is not text"));
    }
    assert!(read(".").unwrap_err().ends_with("is not a file"));
}
