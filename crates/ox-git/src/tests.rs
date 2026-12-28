use std::env;

use ox_protocol::{Change, LineCounts};

use super::*;
use crate::parse::SHOWN;

/// A directory with a repository in `main`, on the branch `main`, that has committed `a.txt`.
struct Fixture {
    directory: TempDir,
    git: Git,
}

const RED: &str = "1\n2\n3\n4\n5\n6\n7\n8\nred\n";
const GREEN: &str = "1\n2\n3\n4\n5\n6\n7\n8\ngreen\n";

impl Fixture {
    fn empty() -> Self {
        let fixture = Self {
            directory: tempfile::tempdir().unwrap(),
            git: Git::new(env::var_os("PATH").unwrap()),
        };
        fixture.run(".", &["init", "--quiet", "--initial-branch=main", "main"]);
        fixture
    }

    fn new() -> Self {
        let fixture = Self::empty();
        fixture.commit("main", "a.txt", RED);
        fixture
    }

    fn path(&self, checkout: &str) -> PathBuf {
        self.directory.path().join(checkout).canonicalize().unwrap()
    }

    /// Runs Git as its user does.
    fn run(&self, checkout: &str, args: &[&str]) {
        let config = [
            "-c",
            "user.name=a",
            "-c",
            "user.email=a@example.com",
            "-c",
            "commit.gpgsign=false",
        ];
        let status = Command::new("git")
            .args(config)
            .args(args)
            .current_dir(self.path(checkout))
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        assert!(status.unwrap().success(), "git {args:?}");
    }

    fn write(&self, checkout: &str, file: &str, text: &str) {
        fs::write(self.path(checkout).join(file), text).unwrap();
    }

    fn commit(&self, checkout: &str, file: &str, text: &str) {
        self.write(checkout, file, text);
        self.run(checkout, &["add", "--all"]);
        self.run(checkout, &["commit", "--quiet", "--message", file]);
    }

    /// Adds a checkout beside `main` on a branch of its own.
    fn branch(&self, name: &str) {
        let path = format!("../{name}");
        self.run("main", &["worktree", "add", "--quiet", &path]);
    }

    fn repository(&self) -> Repository {
        let id = self.git.find(&self.path("main")).unwrap().unwrap();
        self.git.repository(&id).unwrap().unwrap()
    }

    /// The head of each checkout, whether it has changes and how much is unmerged.
    fn state(&self) -> Vec<(String, bool, usize)> {
        let checkouts = self.repository().checkouts.into_iter();
        checkouts
            .map(|checkout| (checkout.head, checkout.changed, checkout.unmerged))
            .collect()
    }

    fn changes(&self, checkout: &str, comparison: Comparison) -> Vec<ChangedFile> {
        let changes = self.git.changes(&self.path(checkout), comparison);
        changes.unwrap()
    }

    /// The lines of each part of `file` that differs.
    fn diff(&self, checkout: &str, comparison: Comparison, file: &ChangedFile) -> Vec<Vec<String>> {
        let from = file.from.as_deref();
        let diff = self
            .git
            .file(&self.path(checkout), comparison, &file.path, from);
        let hunks = diff.unwrap().hunks.into_iter();
        hunks.map(|hunk| hunk.lines).collect()
    }
}

fn changed(path: &str, change: Change, added: usize, removed: usize) -> ChangedFile {
    ChangedFile {
        path: path.into(),
        from: None,
        change,
        lines: Some(LineCounts { added, removed }),
    }
}

#[test]
fn a_repository_is_found_from_each_checkout_and_within_it() {
    let fixture = Fixture::new();
    fixture.branch("fix");
    let id = fixture.path("main/.git");
    fs::create_dir(fixture.path("fix").join("sub")).unwrap();
    for directory in ["main", "fix", "fix/sub"] {
        let found = fixture.git.find(&fixture.path(directory)).unwrap();
        assert_eq!(found.as_ref(), Some(&id));
    }
    assert_eq!(fixture.git.find(&fixture.path(".")).unwrap(), None);
    let gone = fixture.path(".").join("gone");
    assert_eq!(fixture.git.find(&gone).unwrap(), None);
    assert_eq!(fixture.git.repository(&gone).unwrap(), None);
    fixture
        .git
        .changes(&fixture.path("."), Comparison::Uncommitted)
        .unwrap_err();
}

#[test]
fn each_checkout_has_its_own_changes_and_unmerged_commits() {
    let fixture = Fixture::new();
    fixture.branch("fix");
    fixture.branch("gone");
    fixture.commit("fix", "b.txt", "blue\n");
    fixture.commit("fix", "c.txt", "cyan\n");
    fixture.write("main", "new.txt", "new\n");
    fs::remove_dir_all(fixture.path("gone")).unwrap();
    let repository = fixture.repository();
    assert_eq!(repository.base.as_deref(), Some("main"));
    let paths: Vec<_> = repository.checkouts.iter().map(|c| &*c.path).collect();
    let [main, fix] = ["main", "fix"].map(|name| fixture.path(name).display().to_string());
    assert_eq!(paths, [main, fix]);
    let expected = [("main".into(), true, 0), ("fix".into(), false, 2)];
    assert_eq!(fixture.state(), expected);

    fixture.run("fix", &["switch", "--quiet", "--detach"]);
    let (head, ..) = fixture.state().remove(1);
    assert!(head.len() >= 7 && head.bytes().all(|b| b.is_ascii_hexdigit()));
}

#[test]
fn work_is_merged_once_the_base_has_it_even_squashed() {
    let fixture = Fixture::new();
    fixture.branch("fix");
    fixture.commit("fix", "b.txt", "blue\n");
    fixture.commit("fix", "b.txt", "cyan\n");
    let unmerged = |count| assert_eq!(fixture.state()[1].2, count);
    unmerged(2);
    fixture.run("main", &["merge", "--squash", "fix"]);
    fixture.run("main", &["commit", "--quiet", "--message", "fix"]);
    // The base can move on.
    fixture.commit("main", "a.txt", GREEN);
    unmerged(0);
    assert_eq!(fixture.changes("fix", Comparison::Branch), []);

    // Both changed the same line.
    fixture.commit("fix", "b.txt", "teal\n");
    fixture.commit("main", "b.txt", "navy\n");
    unmerged(3);
}

#[test]
fn the_base_is_the_default_branch_here_or_at_the_remote() {
    let fixture = Fixture::new();
    fixture.run("main", &["branch", "--move", "trunk"]);
    assert_eq!(fixture.repository().base, None);
    fixture.run(".", &["clone", "--quiet", "main", "clone"]);
    fixture.run("clone", &["switch", "--quiet", "--create", "fix"]);
    fixture.commit("clone", "b.txt", "blue\n");
    let clone = || {
        let id = fixture.git.find(&fixture.path("clone")).unwrap().unwrap();
        let repository = fixture.git.repository(&id).unwrap().unwrap();
        (repository.base.unwrap(), repository.checkouts[0].unmerged)
    };
    assert_eq!(clone(), ("trunk".into(), 1));
    // Merged at the remote alone, the local branch is behind.
    fixture.run("clone", &["push", "--quiet", "origin", "fix:next"]);
    fixture.run("main", &["merge", "--quiet", "next"]);
    fixture.run("clone", &["fetch", "--quiet"]);
    assert_eq!(clone(), ("trunk".into(), 0));
}

#[test]
fn uncommitted_changes_are_those_of_every_file_not_ignored() {
    let fixture = Fixture::new();
    fixture.commit("main", ".gitignore", "*.log\n");
    fixture.commit("main", "gone.txt", "gone\n");
    fixture.commit("main", "old name.txt", RED);
    fs::write(fixture.path("main").join("image"), [0, 1, 2]).unwrap();
    fixture.write("main", "a.txt", GREEN);
    fixture.run("main", &["add", "a.txt"]);
    fixture.write("main", "a.txt", "0\n1\n2\n3\n4\n5\n6\n7\n8\ngreen\n");
    fixture.write("main", "noise.log", "ignored");
    fixture.write("main", "é [1].txt", "new");
    fs::remove_file(fixture.path("main").join("gone.txt")).unwrap();
    let [old, new] =
        ["old name.txt", "sub/new name.txt"].map(|name| fixture.path("main").join(name));
    fs::create_dir(fixture.path("main").join("sub")).unwrap();
    fs::rename(old, new).unwrap();

    // Files outside the directory asked about count too.
    let changes = fixture.changes("main/sub", Comparison::Uncommitted);
    let expected = [
        changed("a.txt", Change::Modified, 2, 1),
        changed("gone.txt", Change::Deleted, 0, 1),
        ChangedFile {
            lines: None,
            ..changed("image", Change::Added, 0, 0)
        },
        ChangedFile {
            from: Some("old name.txt".into()),
            ..changed("sub/new name.txt", Change::Modified, 0, 0)
        },
        changed("é [1].txt", Change::Added, 1, 0),
    ];
    assert_eq!(changes, expected);
    let diff = |index: usize| fixture.diff("main/sub", Comparison::Uncommitted, &expected[index]);
    assert_eq!(
        diff(0),
        [
            vec!["+0", " 1", " 2", " 3"],
            vec![" 6", " 7", " 8", "-red", "+green"]
        ]
    );
    assert_eq!(diff(1), [["-gone"]]);
    assert!(diff(2).is_empty() && diff(3).is_empty());
    assert_eq!(diff(4), [["+new"]]);
}

#[test]
fn staged_deletions_and_moves_open_as_unstaged_ones_do() {
    let fixture = Fixture::new();
    fixture.commit("main", "gone.txt", "gone\n");
    fixture.run("main", &["rm", "--quiet", "gone.txt"]);
    fixture.run("main", &["mv", "a.txt", "b.txt"]);
    fixture.write("main", "b.txt", GREEN);
    let expected = [
        ChangedFile {
            from: Some("a.txt".into()),
            ..changed("b.txt", Change::Modified, 1, 1)
        },
        changed("gone.txt", Change::Deleted, 0, 1),
    ];
    assert_eq!(fixture.changes("main", Comparison::Uncommitted), expected);
    let diff = |index: usize| fixture.diff("main", Comparison::Uncommitted, &expected[index]);
    assert_eq!(diff(0), [[" 6", " 7", " 8", "-red", "+green"]]);
    assert_eq!(diff(1), [["-gone"]]);
}

#[test]
fn nothing_is_fetched_for_a_clone_without_every_object() {
    let fixture = Fixture::new();
    fixture.commit("main", "a.txt", GREEN);
    fixture.run("main", &["config", "uploadpack.allowFilter", "true"]);
    let from = format!("file://{}", fixture.path("main").display());
    let clone = ["clone", "--quiet", "--filter=blob:none", &from, "clone"];
    fixture.run(".", &clone);
    // The clone has only the files it checked out, so not what `a.txt` was.
    fixture.run("clone", &["reset", "--quiet", "--soft", "HEAD~"]);
    let packs = || {
        let packs = fixture.path("clone/.git/objects/pack");
        fs::read_dir(packs).unwrap().count()
    };
    let before = packs();
    let clone = fixture.path("clone");
    let changes = fixture.git.changes(&clone, Comparison::Uncommitted);
    changes.unwrap_err();
    assert_eq!(packs(), before);
}

#[test]
fn a_change_as_long_as_what_it_replaces_shows_at_once() {
    let fixture = Fixture::new();
    fixture.write("main", "a.txt", &RED.replace("red", "tan"));
    let expected = [changed("a.txt", Change::Modified, 1, 1)];
    assert_eq!(fixture.changes("main", Comparison::Uncommitted), expected);
}

#[test]
fn the_first_files_are_changes_before_any_commit() {
    let fixture = Fixture::empty();
    fixture.write("main", "a.txt", "red\n");
    assert_eq!(fixture.state(), [("main".into(), true, 0)]);
    let expected = [changed("a.txt", Change::Added, 1, 0)];
    assert_eq!(fixture.changes("main", Comparison::Uncommitted), expected);
    assert_eq!(fixture.changes("main", Comparison::Branch), []);
}

#[test]
fn a_file_in_conflict_shows_once_with_its_markers() {
    let fixture = Fixture::new();
    fixture.branch("fix");
    fixture.commit("fix", "a.txt", GREEN);
    fixture.commit("main", "a.txt", &RED.replace("red", "blue"));
    let id = fixture.path("fix");
    let merge = Command::new("git")
        .args(["merge", "main"])
        .current_dir(id)
        .output();
    assert!(!merge.unwrap().status.success());
    let expected = [changed("a.txt", Change::Modified, 4, 0)];
    assert_eq!(fixture.changes("fix", Comparison::Uncommitted), expected);
}

#[test]
fn a_branch_has_its_commits_alone() {
    let fixture = Fixture::new();
    fixture.branch("fix");
    fixture.commit("fix", "a.txt", GREEN);
    fixture.write("fix", "uncommitted.txt", "new\n");
    fixture.commit("main", "b.txt", "of the base\n");
    let expected = [changed("a.txt", Change::Modified, 1, 1)];
    assert_eq!(fixture.changes("fix", Comparison::Branch), expected);
    assert_eq!(
        fixture.diff("fix", Comparison::Branch, &expected[0]),
        [[" 6", " 7", " 8", "-red", "+green"]]
    );
}

#[test]
fn a_long_diff_is_cut() {
    let fixture = Fixture::new();
    fixture.write("main", "long.txt", &"line\n".repeat(SHOWN));
    let diff = fixture.git.file(
        &fixture.path("main"),
        Comparison::Uncommitted,
        "long.txt",
        None,
    );
    let diff = diff.unwrap();
    assert!(diff.cut);
    assert_eq!(diff.hunks[0].lines.len(), SHOWN / "+line".len());
}

#[test]
fn reading_leaves_the_repository_as_it_was() {
    let fixture = Fixture::new();
    fixture.branch("fix");
    fixture.commit("fix", "b.txt", "blue\n");
    fixture.commit("main", "c.txt", "cyan\n");
    fixture.write("main", "a.txt", GREEN);
    fixture.write("main", "new.txt", "new\n");
    // Has Git keep most of an index in a file beside it.
    fixture.run("main", &["config", "core.splitIndex", "true"]);
    let files = || {
        let mut found = Vec::new();
        let mut left = vec![fixture.path("main/.git")];
        while let Some(directory) = left.pop() {
            for entry in fs::read_dir(directory).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    left.push(path);
                } else {
                    found.push((fs::read(&path).unwrap(), path));
                }
            }
        }
        found.sort();
        found
    };
    let before = files();
    fixture.repository();
    for checkout in ["main", "fix"] {
        for comparison in [Comparison::Uncommitted, Comparison::Branch] {
            for file in fixture.changes(checkout, comparison) {
                fixture.diff(checkout, comparison, &file);
            }
        }
    }
    assert_eq!(before, files());
}

#[test]
fn a_directory_has_the_remotes_of_its_repository() {
    let fixture = Fixture::empty();
    let remotes = |path: &Path| fixture.git.remotes(path).unwrap();
    let main = fixture.path("main");
    assert_eq!(remotes(&main), Vec::<String>::new());
    for (name, url) in [("origin", "git@github.com:o/r.git"), ("mine", "/tmp/r")] {
        fixture.run("main", &["remote", "add", name, url]);
    }
    fs::create_dir(main.join("sub")).unwrap();
    assert_eq!(
        remotes(&main.join("sub")),
        ["git@github.com:o/r.git", "/tmp/r"]
    );
    assert_eq!(remotes(&fixture.path(".")), Vec::<String>::new());
    assert_eq!(remotes(&main.join("gone")), Vec::<String>::new());
}
