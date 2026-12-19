package server

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// runGit runs git with args and returns its trimmed output.
func runGit(t *testing.T, args ...string) string {
	t.Helper()
	out, err := exec.Command("git", args...).CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v: %s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

// gitRepo makes a git repository whose one commit holds sub/file.txt and a
// .gitignore that ignores *.log, with git kept from the user's own
// configuration, and returns its path.
func gitRepo(t *testing.T) string {
	t.Helper()
	gitEnv(t)
	return newGitRepo(t)
}

// gitEnv keeps git from the user's own configuration and names its author.
// A parallel test cannot set the environment, so its parent calls gitEnv
// and the test calls newGitRepo.
func gitEnv(t *testing.T) {
	t.Helper()
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	for _, variable := range []string{"GIT_AUTHOR_NAME", "GIT_COMMITTER_NAME"} {
		t.Setenv(variable, "Ox")
	}
	for _, variable := range []string{"GIT_AUTHOR_EMAIL", "GIT_COMMITTER_EMAIL"} {
		t.Setenv(variable, "ox@example.com")
	}
}

// newGitRepo makes gitRepo's repository in the environment gitEnv set.
func newGitRepo(t *testing.T) string {
	t.Helper()
	repo := t.TempDir()
	if err := os.Mkdir(filepath.Join(repo, "sub"), 0o700); err != nil {
		t.Fatal(err)
	}
	for name, text := range map[string]string{"sub/file.txt": "committed\n", ".gitignore": "*.log\n.env*\n"} {
		if err := os.WriteFile(filepath.Join(repo, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	runGit(t, "-C", repo, "init", "-q", "-b", "main")
	runGit(t, "-C", repo, "add", ".")
	runGit(t, "-C", repo, "commit", "-q", "-m", "init")
	return repo
}
