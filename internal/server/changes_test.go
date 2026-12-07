package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/kkestell/ox/internal/config"
	"github.com/kkestell/ox/internal/store"
)

// writeFiles writes each file's text beneath dir.
func writeFiles(t *testing.T, dir string, files map[string]string) {
	t.Helper()
	for name, text := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

// listedChanges lists dir's changes from workspace's branch by path.
func listedChanges(t *testing.T, workspace, dir string) (string, map[string]changedFile) {
	t.Helper()
	result, err := listChanges(workspace, dir, maxChangedFiles)
	if err != nil {
		t.Fatalf("listing %s: %v", dir, err)
	}
	files := map[string]changedFile{}
	for _, f := range result.Files {
		files[f.Path] = f
	}
	return result.Branch, files
}

// byPath keys files by path.
func byPath(files ...changedFile) map[string]changedFile {
	m := map[string]changedFile{}
	for _, f := range files {
		m[f.Path] = f
	}
	return m
}

// A worktree's changes are its commits since it left the workspace's branch
// and its uncommitted and untracked files, counted in lines, and listing them
// leaves the index as it was.
func TestListChangesInWorktree(t *testing.T) {
	repo := gitRepo(t)
	writeFiles(t, repo, map[string]string{"gone.txt": "one\ntwo\n", "still.txt": "still\n", "kind.txt": "a\nb\n"})
	runGit(t, "-C", repo, "add", ".")
	runGit(t, "-C", repo, "commit", "-q", "-m", "more")
	wt := filepath.Join(t.TempDir(), "wt")
	runGit(t, "-C", repo, "worktree", "add", "-q", "-b", "ox/wt", wt)

	writeFiles(t, wt, map[string]string{"sub/file.txt": "committed\nsecond\n", "bin.dat": "\x00\x01"})
	runGit(t, "-C", wt, "add", ".")
	runGit(t, "-C", wt, "commit", "-q", "-m", "edit")
	runGit(t, "-C", wt, "rm", "-q", "gone.txt")
	runGit(t, "-C", wt, "commit", "-q", "-m", "remove")
	writeFiles(t, wt, map[string]string{
		"sub/file.txt": "changed\nsecond\nthird\n",
		"new.txt":      "hello\nworld",
		"empty.txt":    "",
		"blob.bin":     "a\n\x00b\n",
		"ignored.log":  "ignored\n",
	})
	if err := os.Remove(filepath.Join(wt, "kind.txt")); err != nil {
		t.Fatal(err)
	}
	for link, target := range map[string]string{"kind.txt": "still.txt", "link": "sub/file.txt"} {
		if err := os.Symlink(target, filepath.Join(wt, link)); err != nil {
			t.Fatal(err)
		}
	}
	// A mode change is a change; a new stat alone is not.
	if err := os.Chmod(filepath.Join(wt, ".gitignore"), 0o755); err != nil {
		t.Fatal(err)
	}
	// A listing that refreshed the index would rewrite it for this
	// stat-dirty file.
	later := time.Now().Add(time.Hour)
	if err := os.Chtimes(filepath.Join(wt, "still.txt"), later, later); err != nil {
		t.Fatal(err)
	}
	writeFiles(t, repo, map[string]string{"main-only.txt": "main\n"})
	runGit(t, "-C", repo, "add", ".")
	runGit(t, "-C", repo, "commit", "-q", "-m", "main moves on")

	index := runGit(t, "-C", wt, "rev-parse", "--path-format=absolute", "--git-path", "index")
	before, err := os.ReadFile(index)
	if err != nil {
		t.Fatal(err)
	}
	branch, got := listedChanges(t, repo, wt)
	if after, err := os.ReadFile(index); err != nil || !bytes.Equal(after, before) {
		t.Errorf("listing changes rewrote the index: %v", err)
	}
	if branch != "ox/wt" {
		t.Errorf("branch %q, want ox/wt", branch)
	}
	want := byPath(
		changedFile{"sub/file.txt", "modified", 3, 1},
		changedFile{"bin.dat", "added", 0, 0},
		changedFile{"gone.txt", "deleted", 0, 2},
		changedFile{"kind.txt", "modified", 1, 2},
		changedFile{"new.txt", "added", 2, 0},
		changedFile{"empty.txt", "added", 0, 0},
		changedFile{"blob.bin", "added", 0, 0},
		changedFile{"link", "added", 1, 0},
		changedFile{".gitignore", "modified", 0, 0},
	)
	if !maps.Equal(got, want) {
		t.Errorf("listed %v, want %v", got, want)
	}

	// Listed from a subdirectory, paths are relative to it and nothing
	// outside it is listed.
	if _, got := listedChanges(t, repo, filepath.Join(wt, "sub")); !maps.Equal(got, byPath(changedFile{"file.txt", "modified", 3, 1})) {
		t.Errorf("sub listed %v", got)
	}

	// A detached HEAD has no branch.
	runGit(t, "-C", wt, "checkout", "-q", "--detach")
	if branch, _ := listedChanges(t, repo, wt); branch != "" {
		t.Errorf("detached HEAD listed branch %q", branch)
	}

	// A branch with no history in common with the workspace's has no base.
	runGit(t, "-C", wt, "checkout", "-q", "--orphan", "other")
	runGit(t, "-C", wt, "commit", "-q", "-m", "orphan")
	if _, err := listChanges(repo, wt, maxChangedFiles); !errors.Is(err, errNoCommonBase) {
		t.Errorf("an orphan branch returned %v", err)
	}
	// A directory that is another repository lacks the workspace's commits.
	other := gitRepo(t)
	if _, err := listChanges(repo, other, maxChangedFiles); !errors.Is(err, errNoCommonBase) {
		t.Errorf("another repository returned %v", err)
	}
}

// A session in the workspace itself forks from its own HEAD, so its changes
// are its uncommitted and untracked files. A file removed from the index but
// kept on disk is listed once, modified.
func TestListChangesInWorkspace(t *testing.T) {
	repo := gitRepo(t)
	writeFiles(t, repo, map[string]string{"kept.txt": "a\nb\nc\n"})
	runGit(t, "-C", repo, "add", ".")
	runGit(t, "-C", repo, "commit", "-q", "-m", "kept")
	runGit(t, "-C", repo, "rm", "-q", "--cached", "kept.txt")
	writeFiles(t, repo, map[string]string{"kept.txt": "a\nb\nc\nd\n", "sub/file.txt": "edited\n", "staged.txt": "x\n"})
	runGit(t, "-C", repo, "add", "staged.txt")
	branch, got := listedChanges(t, repo, repo)
	want := byPath(
		changedFile{"kept.txt", "modified", 4, 3},
		changedFile{"sub/file.txt", "modified", 1, 1},
		changedFile{"staged.txt", "added", 1, 0},
	)
	if branch != "main" || !maps.Equal(got, want) {
		t.Errorf("the workspace listed %q %v, want main %v", branch, got, want)
	}
}

// A repository with no commits lists every file as added; a directory outside
// a repository fails with errNotRepository.
func TestListChangesWithoutHistory(t *testing.T) {
	gitEnv(t)
	fresh := t.TempDir()
	runGit(t, "-C", fresh, "init", "-q", "-b", "main")
	writeFiles(t, fresh, map[string]string{"staged.txt": "staged\n", "untracked.txt": "new\n"})
	runGit(t, "-C", fresh, "add", "staged.txt")
	branch, got := listedChanges(t, fresh, fresh)
	want := byPath(changedFile{"staged.txt", "added", 1, 0}, changedFile{"untracked.txt", "added", 1, 0})
	if branch != "main" || !maps.Equal(got, want) {
		t.Errorf("a repository with no commits listed %q %v, want main %v", branch, got, want)
	}

	plain := t.TempDir()
	if _, err := listChanges(plain, plain, maxChangedFiles); !errors.Is(err, errNotRepository) {
		t.Errorf("a directory outside a repository returned %v", err)
	}
}

// More changed files than the ceiling fail, counting untracked files before
// the diff and every file after it.
func TestListChangesCeiling(t *testing.T) {
	repo := gitRepo(t)
	writeFiles(t, repo, map[string]string{"a.txt": "a\n", "b.txt": "b\n"})
	if _, err := listChanges(repo, repo, 2); err != nil {
		t.Errorf("two changes at a ceiling of 2 returned %v", err)
	}
	writeFiles(t, repo, map[string]string{"c.txt": "c\n"})
	if _, err := listChanges(repo, repo, 2); err == nil || err.Error() != "more than 2 changed files" {
		t.Errorf("three untracked files at a ceiling of 2 returned %v", err)
	}
	os.Remove(filepath.Join(repo, "c.txt"))
	// A file removed from the index but kept on disk is one change.
	runGit(t, "-C", repo, "rm", "-q", "--cached", "sub/file.txt")
	if _, err := listChanges(repo, repo, 3); err != nil {
		t.Errorf("two untracked files and one removed from the index at a ceiling of 3 returned %v", err)
	}
	writeFiles(t, repo, map[string]string{"sub/file.txt": "edited\n"})
	if _, err := listChanges(repo, repo, 2); err == nil || err.Error() != "more than 2 changed files" {
		t.Errorf("two untracked files and an edit at a ceiling of 2 returned %v", err)
	}
}

// session/list_changes lists the changes in a session's directory.
func TestSessionListChanges(t *testing.T) {
	repo := gitRepo(t)
	writeFiles(t, repo, map[string]string{"sub/file.txt": "edited\n", "new.txt": "new\n"})
	st := openStore(t)
	storeParked(t, st, repo, &store.Session{ID: "s", Harness: "fake"})
	s, err := newServer(st, &config.Config{}, 0, nil, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := connect(t, s)

	var result changes
	raw := c.call("session/list_changes", map[string]string{"session_id": "s"})
	if err := json.Unmarshal(raw, &result); err != nil {
		t.Fatalf("session/list_changes returned %s", raw)
	}
	want := byPath(changedFile{"sub/file.txt", "modified", 1, 1}, changedFile{"new.txt", "added", 1, 0})
	if got := byPath(result.Files...); result.Branch != "main" || !maps.Equal(got, want) {
		t.Errorf("listed %s, want main %v", raw, want)
	}

	for _, refusal := range []struct {
		params  map[string]string
		code    int
		message string
	}{
		{map[string]string{}, -32602, "session_id is required"},
		{map[string]string{"session_id": "missing"}, -32001, "session not found"},
	} {
		response := c.request("session/list_changes", refusal.params)
		if response.Error == nil || response.Error.Code != refusal.code || !strings.Contains(response.Error.Message, refusal.message) {
			t.Errorf("%v: %.200s %+v, want error %d %q", refusal.params, response.Result, response.Error, refusal.code, refusal.message)
		}
	}
}
