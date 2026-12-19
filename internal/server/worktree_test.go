package server

import (
	"database/sql"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/config"
	"github.com/kkestell/ox/internal/fake"
	"github.com/kkestell/ox/internal/jsonrpc"
	"github.com/kkestell/ox/internal/openrouter"
	"github.com/kkestell/ox/internal/store"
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

// registered lists the worktrees git registers for repo.
func registered(t *testing.T, repo string) []string {
	t.Helper()
	var paths []string
	for line := range strings.Lines(runGit(t, "-C", repo, "worktree", "list", "--porcelain")) {
		if path, ok := strings.CutPrefix(strings.TrimSpace(line), "worktree "); ok {
			paths = append(paths, path)
		}
	}
	return paths
}

// oxBranches lists repo's branches named ox/….
func oxBranches(t *testing.T, repo string) []string {
	t.Helper()
	return strings.Fields(runGit(t, "-C", repo, "branch", "--list", "--format=%(refname:short)", "ox/*"))
}

// nothingLeft checks that repo has only its own checkout and no ox/ branch,
// and that worktrees holds nothing.
func nothingLeft(t *testing.T, repo, worktrees string) {
	t.Helper()
	if paths := registered(t, repo); len(paths) != 1 {
		t.Fatalf("git registers %v", paths)
	}
	if branches := oxBranches(t, repo); len(branches) != 0 {
		t.Fatalf("branches %v were left", branches)
	}
	if entries, err := os.ReadDir(worktrees); err == nil && len(entries) != 0 {
		t.Fatalf("the worktree directory holds %v", entries)
	}
}

// gitGate puts a stand-in for git first on PATH that holds each git command
// whose arguments contain command, such as "worktree add", until open is
// called, and returns open and waiting, which returns once n such commands
// are held. The test fails if two worktree adds ever run at once. Call it
// after creating the server, so cleanup opens the gate before Close waits.
func gitGate(t *testing.T, command string) (open func(), waiting func(n int)) {
	t.Helper()
	real, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	script := "#!/bin/sh\n" +
		"dir=\"" + dir + "\"\n" +
		"case \" $* \" in *\" " + command + " \"*)\n" +
		"  touch \"$dir/waiting.$$\"\n" +
		"  while [ ! -e \"$dir/open\" ]; do sleep .02; done;;\n" +
		"esac\n" +
		"case \" $* \" in *\" worktree add \"*) ;; *) exec \"" + real + "\" \"$@\";; esac\n" +
		"touch \"$dir/running.$$\"\n" +
		"for other in \"$dir\"/running.*; do\n" +
		"  [ \"$other\" != \"$dir/running.$$\" ] && [ -e \"$other\" ] && touch \"$dir/overlap\"\n" +
		"done\n" +
		"\"" + real + "\" \"$@\"\n" +
		"status=$?\n" +
		"rm \"$dir/running.$$\"\n" +
		"exit $status\n"
	standIn(t, dir, "git", script)
	open = func() {
		if err := os.WriteFile(filepath.Join(dir, "open"), nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() {
		if exists(filepath.Join(dir, "overlap")) {
			t.Error("two worktree adds ran at once")
		}
	})
	t.Cleanup(open)
	waiting = func(n int) {
		t.Helper()
		expired := expiry(t)
		for {
			held, _ := filepath.Glob(filepath.Join(dir, "waiting.*"))
			if len(held) >= n {
				return
			}
			select {
			case <-expired:
				t.Fatalf("%d git commands held, not %d", len(held), n)
			case <-time.After(10 * time.Millisecond):
			}
		}
	}
	return open, waiting
}

// worktreeConfig offers the fake harness, which also titles sessions, and
// allows children.
var worktreeConfig = &config.Config{
	Harnesses:     map[string]config.Harness{"fake": {Models: []config.Model{{ID: "m"}}}},
	Titling:       config.Titling{Harness: "fake", Model: "m"},
	MaxChildDepth: 1,
}

// worktreeServer serves st with the fake harness, making worktrees in
// worktrees.
func worktreeServer(t *testing.T, st *store.Store, worktrees string) *Server {
	t.Helper()
	s, err := open(st, worktreeConfig, 0, map[string]agent.Harness{"fake": {Start: fake.Start, Ask: fake.Ask}}, MCP{}, worktrees, os.TempDir(), "", openrouter.NewMemory(""))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return s
}

// recordingServer is worktreeServer, allowing children, whose harness tells,
// for each agent it starts, the session's ID and the directory it runs in.
func recordingServer(t *testing.T, st *store.Store, worktrees string) (*Server, <-chan [2]string) {
	t.Helper()
	starts := make(chan [2]string, 64)
	start := func(options agent.Options) (agent.Agent, error) {
		starts <- [2]string{options.SessionID, options.Workspace}
		return fake.Start(options)
	}
	s, err := open(st, lifecycleConfig, 0, map[string]agent.Harness{"fake": {Start: start, Ask: fake.Ask}}, MCP{}, worktrees, os.TempDir(), "", openrouter.NewMemory(""))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return s, starts
}

// startedIn is the directory the next agent recordingServer starts for
// sessionID runs in.
func startedIn(t *testing.T, starts <-chan [2]string, sessionID string) string {
	t.Helper()
	expired := expiry(t)
	for {
		select {
		case started := <-starts:
			if started[0] == sessionID {
				return started[1]
			}
		case <-expired:
			t.Fatalf("no agent started for session %s before the test's deadline", sessionID)
		}
	}
}

// unsaved checks that response is the refusal of a worktree with unsaved
// work, for reason.
func unsaved(t *testing.T, response message, reason string) {
	t.Helper()
	if response.Error == nil || response.Error.Code != worktreeUnsaved || response.Error.Message != reason {
		t.Fatalf("got %+v, not the refusal %d %q", response.Error, worktreeUnsaved, reason)
	}
}

// offersWorktree is workspace/get's report of whether the workspace can have
// a worktree session.
func offersWorktree(t *testing.T, c *client, workspaceID string) bool {
	t.Helper()
	var result struct {
		Repository *bool `json:"repository"`
	}
	if err := json.Unmarshal(c.call("workspace/get", map[string]string{"workspace_id": workspaceID}), &result); err != nil || result.Repository == nil {
		t.Fatalf("workspace/get returned no repository: %v", err)
	}
	return *result.Repository
}

// createParams are session/create's params for the fake harness in a
// worktree, with a first prompt.
func createParams(workspaceID string) map[string]any {
	return map[string]any{"workspace_id": workspaceID, "harness": "fake", "model": "m", "permission_mode": "manual", "worktree": true, "text": "first"}
}

// worktreeSession creates a session in a worktree of the workspace and
// returns its entry.
func worktreeSession(t *testing.T, c *client, workspaceID string) listedEntry {
	t.Helper()
	var created struct {
		SessionID string `json:"session_id"`
	}
	json.Unmarshal(c.call("session/create", createParams(workspaceID)), &created)
	// The session's first start makes its worktree.
	c.idle(created.SessionID)
	c.forget(created.SessionID)
	sess := listed(t, c, created.SessionID)
	if sess.Worktree == "" {
		t.Fatalf("session %s was created without a worktree", sess.SessionID)
	}
	return sess
}

// A worktree session runs in the worktree's copy of its workspace, on a new
// branch, holding only committed files.
func TestWorktreeSession(t *testing.T) {
	repo := gitRepo(t)
	runGit(t, "-C", repo, "config", "worktree.useRelativePaths", "true")
	if err := os.WriteFile(filepath.Join(repo, "sub", "untracked.txt"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	// A failing hook would undo the checkout if it ran.
	hook := filepath.Join(repo, ".git", "hooks", "post-checkout")
	marker := filepath.Join(t.TempDir(), "hook-ran")
	if err := os.WriteFile(hook, []byte("#!/bin/sh\ntouch "+marker+"\nexit 1\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	for name, text := range map[string]string{
		".env": "secret\n", ".env.local": "local\n", "build.log": "build\n", "sub/local.log": "log\n",
		".worktreeinclude": ".env*\nsub/*.log\nsub/file.txt\n",
	} {
		if err := os.WriteFile(filepath.Join(repo, name), []byte(text), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Chmod(filepath.Join(repo, ".env.local"), 0o600); err != nil {
		t.Fatal(err)
	}
	worktrees := t.TempDir()
	s := worktreeServer(t, openStore(t), worktrees)
	c := connect(t, s)
	subWorkspace := addWorkspace(t, c, filepath.Join(repo, "sub"))
	if !offersWorktree(t, c, subWorkspace) {
		t.Fatal("workspace/get reported a repository's subfolder outside a repository")
	}
	sess := worktreeSession(t, c, subWorkspace)

	physical, err := filepath.EvalSymlinks(worktrees)
	if err != nil {
		t.Fatal(err)
	}
	if sess.Worktree != filepath.Join(physical, sess.SessionID) || sess.Directory != filepath.Join(sess.Worktree, "sub") {
		t.Fatalf("the session was listed in %q with worktree %q, not in %s", sess.Directory, sess.Worktree, physical)
	}
	if branches := oxBranches(t, repo); len(branches) != 1 || branches[0] != "ox/"+filepath.Base(sess.Worktree) {
		t.Fatalf("branches %v, not the worktree's", branches)
	}
	if _, err := os.Stat(marker); err == nil {
		t.Fatal("the post-checkout hook ran")
	}
	for name, want := range map[string]string{".env": "secret\n", ".env.local": "local\n", "sub/local.log": "log\n", "sub/file.txt": "committed\n"} {
		if got, err := os.ReadFile(filepath.Join(sess.Worktree, name)); err != nil || string(got) != want {
			t.Fatalf("worktree %s is %q, %v; want %q", name, got, err, want)
		}
	}
	if info, err := os.Stat(filepath.Join(sess.Worktree, ".env")); err != nil || info.Mode().Perm() != 0o755 {
		t.Fatalf(".env mode %v, %v; want 0755", info, err)
	}
	if exists(filepath.Join(sess.Worktree, "build.log")) {
		t.Fatal("build.log is not listed in .worktreeinclude and was copied")
	}
	if names := dirNames(t, sess.Directory); !slices.Equal(names, []string{"file.txt", "local.log"}) {
		t.Fatalf("the worktree's folder holds %v", names)
	}

	if response := c.request("workspace/create", map[string]string{"path": sess.Directory}); response.Error == nil ||
		!strings.Contains(response.Error.Message, "inside a session's worktree") {
		t.Fatalf("workspace/create in the worktree returned %+v", response)
	}

	t.Log("other sessions see where the worktree session works")
	params := createParams(addWorkspace(t, c, filepath.Join(repo, "sub")))
	delete(params, "worktree")
	var plain struct {
		SessionID string `json:"session_id"`
	}
	json.Unmarshal(c.call("session/create", params), &plain)
	text, refused := attach(t, s, plain.SessionID).tool("list_sessions", map[string]any{})
	var others []struct {
		SessionID string `json:"session_id"`
		Directory string `json:"directory"`
		Worktree  string `json:"worktree"`
	}
	if err := json.Unmarshal([]byte(text), &others); refused || err != nil || len(others) != 1 ||
		others[0].SessionID != sess.SessionID || others[0].Directory != sess.Directory || others[0].Worktree != sess.Worktree {
		t.Fatalf("list_sessions listed %q, not %+v", text, sess)
	}

	t.Log("a message names the directory its sender works in")
	fromSess := attach(t, s, sess.SessionID)
	kid := fromSess.child(map[string]string{"name": "kid", "title": "Kid", "message": "first"})
	c.idle(kid.SessionID)
	c.forget(kid.SessionID)
	if text, refused := fromSess.tool("send_message", map[string]string{"to": kid.SessionID, "text": "hello"}); refused {
		t.Fatalf("send_message returned %q", text)
	}
	if reply := c.update(kid.SessionID, "result").Result.Text; !strings.Contains(reply, "hello") || !strings.Contains(reply, " in "+sess.Directory+":\n") {
		t.Fatalf("the message reached the model as %q, without its sender's directory %s", reply, sess.Directory)
	}

	if err := os.Rename(filepath.Join(repo, "sub"), filepath.Join(repo, "moved")); err != nil {
		t.Fatal(err)
	}
	if got := c.call("session/read_file", map[string]string{"session_id": sess.SessionID, "path": "file.txt"}); string(got) != `{"text":"committed\n"}` {
		t.Fatalf("reading the worktree after moving its source subfolder returned %s", got)
	}
}

// Opening Files before the first checkout waits for the directory, without
// holding up file requests to another session.
func TestWorktreeFilesDuringCheckout(t *testing.T) {
	repo, st, worktrees := gitRepo(t), openStore(t), t.TempDir()
	dir := filepath.Join(repo, "sub")
	workspaceID := storeParked(t, st, dir, &store.Session{ID: "parked", Harness: "fake", Model: "m"})
	synctest.Test(t, func(t *testing.T) {
		// Open here so the loaded parked session also runs in the bubble.
		s := worktreeServer(t, st, worktrees)
		gate := make(chan struct{})
		released := false
		defer func() {
			if !released {
				close(gate)
			}
		}()
		var sess created
		err := s.createTopLevel(workspaceID, &store.Session{Harness: "fake", Model: "m", PermissionMode: "manual"}, true, "", func(c created) {
			sess = c
		}, func(*session) agent.Input {
			<-gate
			return agent.Input{MessageID: "first", Text: "first", Content: "first"}
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := os.Stat(sess.Directory); !errors.Is(err, fs.ErrNotExist) {
			t.Fatalf("the published directory already exists or could not be checked: %v", err)
		}
		request := func(method, id, path string) *jsonrpc.Response {
			return answer(s, `{"jsonrpc":"2.0","id":1,"method":"`+method+`","params":{"session_id":"`+id+`","path":"`+path+`"}}`)
		}
		listing, reading := make(chan *jsonrpc.Response, 1), make(chan *jsonrpc.Response, 1)
		go func() { listing <- request("session/list_folder", sess.SessionID, "") }()
		go func() { reading <- request("session/read_file", sess.SessionID, "file.txt") }()
		synctest.Wait()
		for method, responses := range map[string]<-chan *jsonrpc.Response{"session/list_folder": listing, "session/read_file": reading} {
			select {
			case r := <-responses:
				t.Fatalf("%s replied before checkout: %+v", method, r)
			default:
			}
		}
		check := func(r *jsonrpc.Response, want string) {
			t.Helper()
			got, err := json.Marshal(r.Result)
			if r.Error != nil || err != nil || string(got) != want {
				t.Fatalf("got %s, %v, %+v; want %s", got, err, r.Error, want)
			}
		}
		const entries = `{"entries":[{"name":"file.txt","folder":false}]}`
		check(request("session/list_folder", "parked", ""), entries)
		close(gate)
		released = true
		check(<-listing, entries)
		check(<-reading, `{"text":"committed\n"}`)
	})
}

// Reading a finished worktree and answering an approval do not wait for
// another session's checkout to release worktreeGit.
func TestWorktreeFilesDuringAnotherCheckout(t *testing.T) {
	repo := gitRepo(t)
	c := connect(t, worktreeServer(t, openStore(t), t.TempDir()))
	workspace := addWorkspace(t, c, filepath.Join(repo, "sub"))
	a := worktreeSession(t, c, workspace)
	c.call("session/send", map[string]string{"session_id": a.SessionID, "text": `approve Bash {"command":"ls"}`})
	asked := c.update(a.SessionID, "approval")

	open, waiting := gitGate(t, "worktree add")
	var b created
	if err := json.Unmarshal(c.call("session/create", createParams(workspace)), &b); err != nil {
		t.Fatal(err)
	}
	waiting(1)
	params := map[string]string{"session_id": a.SessionID}
	c.call("session/list_folder", params)
	if got := c.call("session/read_file", map[string]string{"session_id": a.SessionID, "path": "file.txt"}); string(got) != `{"text":"committed\n"}` {
		t.Fatalf("read_file returned %s", got)
	}
	c.call("session/list_changes", params)
	c.call("session/approve", map[string]any{"session_id": a.SessionID, "request_id": asked.RequestID, "response": map[string]string{"behavior": "allow"}})
	c.idle(a.SessionID)
	open()
	c.idle(b.SessionID)
}

// A creation in a workspace that cannot have a worktree is refused and makes
// nothing. A session whose first start cannot make its worktree leaves no
// worktree or branch, stays listed and parked, drops its first prompt, and
// reports why, and its next send fails the same way.
func TestWorktreeCreationFails(t *testing.T) {
	plain := t.TempDir()
	empty := t.TempDir()
	repo := gitRepo(t)
	runGit(t, "-C", empty, "init", "-q")
	untracked := filepath.Join(repo, "untracked-only")
	if err := os.Mkdir(untracked, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(untracked, "new.txt"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	// .worktreeinclude lists the only file of the ignored-only folder.
	ignoredOnly := gitRepo(t)
	if err := os.Mkdir(filepath.Join(ignoredOnly, "ignored-only"), 0o700); err != nil {
		t.Fatal(err)
	}
	for name, text := range map[string]string{"ignored-only/.env": "x", ".worktreeinclude": "ignored-only/.env\n"} {
		if err := os.WriteFile(filepath.Join(ignoredOnly, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	badInclude := gitRepo(t)
	if err := os.Mkdir(filepath.Join(badInclude, ".worktreeinclude"), 0o700); err != nil {
		t.Fatal(err)
	}
	unreadable := gitRepo(t)
	secret := filepath.Join(unreadable, ".env")
	if err := os.WriteFile(secret, []byte("x"), 0o000); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(unreadable, ".worktreeinclude"), []byte(".env\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	// HEAD has data as a symlink out of the checkout; the main checkout has
	// it as a directory holding a listed file.
	outside := t.TempDir()
	linked := gitRepo(t)
	if err := os.Symlink(outside, filepath.Join(linked, "data")); err != nil {
		t.Fatal(err)
	}
	runGit(t, "-C", linked, "add", "data")
	runGit(t, "-C", linked, "commit", "-q", "-m", "link")
	if err := os.Remove(filepath.Join(linked, "data")); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(linked, "data", "x"), 0o700); err != nil {
		t.Fatal(err)
	}
	for name, text := range map[string]string{"data/x/y.log": "y", ".worktreeinclude": "data/x/y.log\n"} {
		if err := os.WriteFile(filepath.Join(linked, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	failures := []struct {
		name, workspace, worktrees, want string
		repo                             string
	}{
		{"not a repository", plain, t.TempDir(), "not a git repository", ""},
		{"empty repository", empty, t.TempDir(), "repository has no commit", empty},
		{"untracked folder", untracked, t.TempDir(), "untracked-only is not in the worktree", repo},
		{"included untracked folder", filepath.Join(ignoredOnly, "ignored-only"), t.TempDir(), "ignored-only is not in the worktree", ignoredOnly},
		{"inside the repository", filepath.Join(repo, "sub"), filepath.Join(repo, "worktrees"), "is inside the repository", repo},
		{"unreadable include file", badInclude, t.TempDir(), "worktreeinclude", badInclude},
		{"unreadable listed file", unreadable, t.TempDir(), "copy .env", unreadable},
		{"copy through a symlink", linked, t.TempDir(), "outside the worktree", linked},
		{"folder through a symlink", filepath.Join(linked, "data", "x"), t.TempDir(), "data/x is not in the worktree", linked},
	}
	t.Run("workspace/get", func(t *testing.T) {
		c := connect(t, worktreeServer(t, openStore(t), t.TempDir()))
		if offersWorktree(t, c, addWorkspace(t, c, plain)) {
			t.Fatal("workspace/get reported a directory outside any repository as in one")
		}
		if offersWorktree(t, c, addWorkspace(t, c, empty)) {
			t.Fatal("workspace/get offered a worktree in a repository without a commit")
		}
		if response := c.request("workspace/get", map[string]string{"workspace_id": "1AfUXwLfh7d"}); response.Error == nil ||
			response.Error.Message != "workspace not found" {
			t.Fatalf("workspace/get for an unknown workspace returned %+v", response)
		}
	})
	for _, failure := range failures {
		t.Run(failure.name, func(t *testing.T) {
			if failure.name == "unreadable listed file" && os.Geteuid() == 0 {
				t.Skip("root reads any file")
			}
			c := connect(t, worktreeServer(t, openStore(t), failure.worktrees))
			params := createParams(addWorkspace(t, c, failure.workspace))
			params["images"] = []string{pngBase64(16)}
			response := c.request("session/create", params)
			refused := slices.Contains([]string{"not a repository", "empty repository", "inside the repository"}, failure.name)
			if refused {
				if response.Error == nil || !strings.Contains(response.Error.Message, failure.want) {
					t.Fatalf("session/create returned %+v, not %q", response, failure.want)
				}
				if sessions := allListed(t, c); len(sessions) != 0 {
					t.Fatalf("listed %+v", sessions)
				}
			} else {
				var created struct {
					SessionID string `json:"session_id"`
					MessageID string `json:"message_id"`
				}
				if response.Error != nil || json.Unmarshal(response.Result, &created) != nil || created.MessageID == "" {
					t.Fatalf("session/create returned %+v", response)
				}
				id := created.SessionID
				dropped := c.update(id, agent.UpdatePromptCancelled)
				if dropped.MessageID != created.MessageID {
					t.Fatalf("session %s dropped %+v, not its first prompt %s", id, dropped, created.MessageID)
				}
				if len(dropped.Images) != 0 {
					t.Fatalf("session %s dropped its first prompt naming images %q, though none was stored", id, imageIDs(dropped.Images))
				}
				if exited := c.update(id, agent.UpdateExited); !strings.Contains(exited.Error, failure.want) {
					t.Fatalf("session %s exited with %q, not %q", id, exited.Error, failure.want)
				}
				if sessions := allListed(t, c); len(sessions) != 1 || sessions[0].SessionID != id {
					t.Fatalf("listed %+v", sessions)
				}
				if state := listed(t, c, id).State; state != agent.StateParked {
					t.Fatalf("session %s is %s, not parked", id, state)
				}
				if files := c.request("session/list_folder", map[string]string{"session_id": id}); files.Error == nil || files.Error.Code != operationFailed {
					t.Fatalf("listing the failed worktree returned %+v", files)
				}
				if state := listed(t, c, id).State; state != agent.StateParked {
					t.Fatalf("listing files left session %s %s, not parked", id, state)
				}
				if exists(listed(t, c, id).Worktree) {
					t.Fatal("listing files made the worktree")
				}
				if again := c.request("session/send", map[string]string{"session_id": id, "text": "again"}); again.Error == nil || !strings.Contains(again.Error.Message, failure.want) {
					t.Fatalf("a send to session %s returned %+v, not %q", id, again.Error, failure.want)
				}
			}
			if failure.repo != "" {
				nothingLeft(t, failure.repo, failure.worktrees)
			}
			if entries, err := os.ReadDir(outside); err != nil || len(entries) != 0 {
				t.Fatalf("the directory a worktree symlink leads to holds %v, %v", entries, err)
			}
			if failure.name == "inside the repository" && exists(failure.worktrees) {
				t.Fatalf("the refused worktree directory %s was made", failure.worktrees)
			}
		})
	}
}

// A workspace whose session is making its worktree at its first start is not
// removed, and the session then holds its prompt.
func TestWorkspaceWithAStartingSessionIsNotRemoved(t *testing.T) {
	repo := gitRepo(t)
	worktrees := t.TempDir()
	c := connect(t, worktreeServer(t, openStore(t), worktrees))
	open, waiting := gitGate(t, "worktree add")
	sub := addWorkspace(t, c, filepath.Join(repo, "sub"))
	var created struct {
		SessionID string `json:"session_id"`
	}
	json.Unmarshal(c.call("session/create", createParams(sub)), &created)
	waiting(1)
	if response := c.request("workspace/remove", map[string]string{"workspace_id": sub}); response.Error == nil || response.Error.Message != "workspace has sessions" {
		t.Fatalf("workspace/remove returned %+v", response)
	}
	open()
	if queued := c.update(created.SessionID, agent.UpdatePromptQueued); queued.Text != "first" {
		t.Fatalf("the session took %+v", queued)
	}
}

// Shutdown waits for an admitted session's checkout without starting its
// harness or holding up the stop of an unrelated session.
func TestWorktreeCloseDuringCheckout(t *testing.T) {
	repo := gitRepo(t)
	worktrees := t.TempDir()
	st := openStore(t)
	s, launches := recordingServer(t, st, worktrees)
	c := connect(t, s)
	open, waiting := gitGate(t, "worktree add")
	var created struct {
		SessionID string `json:"session_id"`
		MessageID string `json:"message_id"`
	}
	workspace := addWorkspace(t, c, filepath.Join(repo, "sub"))
	json.Unmarshal(c.call("session/create", createParams(workspace)), &created)
	waiting(1)
	ready := createFake(t, c, workspace, "approve Read {}", nil)
	c.update(ready, agent.UpdateApproval)
	if launched := <-launches; launched[0] != ready {
		t.Fatalf("unexpected launch while checkout was held: %v", launched)
	}
	s.mu.Lock()
	done := s.sessions[created.SessionID].done
	s.mu.Unlock()
	closed := make(chan struct{})
	go func() {
		s.Close()
		select {
		case <-done:
		default:
			t.Error("Close returned before the session doing the checkout ended")
		}
		close(closed)
	}()
	expired := expiry(t)
	c.update(ready, agent.UpdateParked)
	select {
	case <-closed:
		t.Fatal("Close returned during a checkout")
	default:
	}
	open()
	terminal := func() agent.Update {
		return c.updateWhere(created.SessionID, func(u agent.Update) bool {
			return u.Type == agent.UpdatePromptCancelled || u.Type == agent.UpdateExited || u.Type == agent.UpdatePromptQueued
		})
	}
	if dropped := terminal(); dropped.Type != agent.UpdatePromptCancelled || dropped.MessageID != created.MessageID {
		t.Fatalf("shutdown did not drop the opening prompt: %+v", dropped)
	}
	if exited := terminal(); exited.Type != agent.UpdateExited || exited.Error != "daemon is shutting down" {
		t.Fatalf("shutdown did not report the refused launch: %+v", exited)
	}
	select {
	case <-closed:
	case <-expired:
		t.Fatal("Close did not return once the checkout ended")
	}
	select {
	case launched := <-launches:
		t.Fatalf("shutdown allowed an uncommitted launch: %v", launched)
	default:
	}
	sess := listed(t, connect(t, worktreeServer(t, st, worktrees)), created.SessionID)
	if !exists(sess.Worktree) || !slices.Contains(oxBranches(t, repo), worktreeBranch(sess.Worktree)) {
		t.Fatalf("session %+v lost its worktree or branch %v", sess, oxBranches(t, repo))
	}
}

// Delete refuses a worktree with untracked files, with a submodule holding
// commits no remote has, or on no branch, and otherwise removes it, with its
// ignored files and submodules, and keeps its branch.
func TestWorktreeDelete(t *testing.T) {
	repo := gitRepo(t)
	runGit(t, "-C", repo, "config", "status.showUntrackedFiles", "no")
	s, _ := recordingServer(t, openStore(t), t.TempDir())
	c := connect(t, s)
	workspaceID := addWorkspace(t, c, filepath.Join(repo, "sub"))
	sess := worktreeSession(t, c, workspaceID)
	destroy := func() message {
		t.Helper()
		return c.request("session/destroy", map[string]string{"session_id": sess.SessionID})
	}

	untracked := filepath.Join(sess.Directory, "untracked.txt")
	if err := os.WriteFile(untracked, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	unsaved(t, destroy(), "worktree has uncommitted changes")
	listed(t, c, sess.SessionID)
	if _, err := os.Stat(untracked); err != nil {
		t.Fatal(err)
	}
	os.Remove(untracked)

	branch := "ox/" + filepath.Base(sess.Worktree)
	runGit(t, "-C", sess.Worktree, "checkout", "-q", "--detach")
	unsaved(t, destroy(), "worktree HEAD is not on a branch")
	runGit(t, "-C", sess.Worktree, "checkout", "-q", branch)

	if err := os.WriteFile(filepath.Join(sess.Directory, "work.txt"), []byte("work\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	runGit(t, "-C", sess.Worktree, "add", ".")
	runGit(t, "-C", sess.Worktree, "commit", "-q", "-m", "work")

	lib := t.TempDir()
	runGit(t, "-C", lib, "init", "-q", "-b", "main")
	runGit(t, "-C", lib, "commit", "-q", "--allow-empty", "-m", "lib")
	runGit(t, "-C", sess.Worktree, "-c", "protocol.file.allow=always", "submodule", "add", "-q", lib, "lib")
	runGit(t, "-C", sess.Worktree, "commit", "-q", "-m", "add lib")
	checkout := filepath.Join(sess.Worktree, "lib")
	// Isolating from the submodule would leave the new branch in Git metadata
	// the owner's checkout removal below destroys, even for a clean checkout.
	c.call("session/configure", map[string]string{"session_id": sess.SessionID, "permission_mode": "yolo"})
	parent, finish := activeCaller(t, s, c, sess.SessionID)
	borrower := parent.child(map[string]string{"name": "borrower", "title": "Borrower", "message": "hi", "dir": checkout})
	finish()
	reportsTaken(t, c, sess.SessionID, map[string]int{borrower.SessionID: 1})
	fromLib, finishLib := activeCaller(t, s, c, borrower.SessionID)
	if text, refused := fromLib.tool("create_session", map[string]any{"name": "isolated", "title": "Isolated", "message": "hi", "worktree": true}); !refused || text != "the source repository is stored inside a session's worktree" {
		t.Fatalf("isolating from a disposable submodule returned %q, refused=%v", text, refused)
	}
	finishLib()
	c.idle(borrower.SessionID)
	if got := oxBranches(t, checkout); len(got) != 0 {
		t.Fatalf("refusal left submodule branches: %v", got)
	}

	inside := filepath.Join(checkout, "untracked.txt")
	if err := os.WriteFile(inside, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	unsaved(t, destroy(), "worktree has uncommitted changes")
	os.Remove(inside)
	runGit(t, "-C", checkout, "commit", "-q", "--allow-empty", "-m", "local")
	runGit(t, "-C", sess.Worktree, "commit", "-q", "-am", "lib moves on")
	unsaved(t, destroy(), "worktree has submodule commits that are not pushed")
	runGit(t, "-C", checkout, "push", "-q", "origin", "HEAD:refs/heads/pushed")

	commit := runGit(t, "-C", sess.Worktree, "rev-parse", "HEAD")
	if err := os.WriteFile(filepath.Join(sess.Directory, "build.log"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if response := destroy(); response.Error != nil {
		t.Fatalf("deleting a clean worktree returned %+v", response.Error)
	}
	if _, err := os.Stat(sess.Worktree); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("the worktree folder remains: %v", err)
	}
	if paths := registered(t, repo); len(paths) != 1 {
		t.Fatalf("git registers %v", paths)
	}
	if got := runGit(t, "-C", repo, "rev-parse", branch); got != commit {
		t.Fatalf("the branch is at %s, not the worktree's commit %s", got, commit)
	}

	// A submodule checked out at a commit Git fetched, which only a tag
	// reaches, or which a shallow clone fetched without its history, holds
	// no commit of its own, so the worktree deletes.
	runGit(t, "-C", lib, "commit", "-q", "--allow-empty", "-m", "tagged")
	runGit(t, "-C", lib, "tag", "v1")
	tagged := runGit(t, "-C", lib, "rev-parse", "HEAD")
	runGit(t, "-C", lib, "reset", "-q", "--hard", "HEAD~1")
	runGit(t, "-C", lib, "commit", "-q", "--allow-empty", "-m", "tip")
	for _, pin := range []struct {
		name string
		add  []string
		pin  [][]string
	}{
		{"tag", []string{lib}, [][]string{{"checkout", "-q", "v1"}}},
		{"shallow", []string{"--depth", "1", "file://" + lib}, [][]string{{"fetch", "-q", "--depth", "1", "origin", tagged}, {"checkout", "-q", tagged}}},
	} {
		sess = worktreeSession(t, c, workspaceID)
		runGit(t, append([]string{"-C", sess.Worktree, "-c", "protocol.file.allow=always", "submodule", "add", "-q"}, append(pin.add, "lib")...)...)
		for _, args := range pin.pin {
			runGit(t, append([]string{"-C", filepath.Join(sess.Worktree, "lib"), "-c", "protocol.file.allow=always"}, args...)...)
		}
		runGit(t, "-C", sess.Worktree, "commit", "-q", "-am", "pin lib")
		if response := destroy(); response.Error != nil {
			t.Fatalf("deleting a worktree with a submodule pinned by %s returned %+v", pin.name, response.Error)
		}
		if _, err := os.Stat(sess.Worktree); !errors.Is(err, fs.ErrNotExist) {
			t.Fatalf("the worktree with a submodule pinned by %s remains: %v", pin.name, err)
		}
	}
}

// isolatedChild starts a worktree child from a running turn and waits for
// its parent to finish receiving its first report.
func isolatedChild(t *testing.T, s *Server, c *client, parent string) childResult {
	t.Helper()
	c.call("session/configure", map[string]string{"session_id": parent, "permission_mode": "yolo"})
	m, finish := activeCaller(t, s, c, parent)
	kid := m.child(map[string]any{"name": "isolated", "title": "Isolated", "message": "hi", "worktree": true})
	finish()
	reportsTaken(t, c, parent, map[string]int{kid.SessionID: 1})
	return kid
}

// A grandchild may still write to the child's worktree as its process exits.
// The second worktree check must precede even the first descendant's removal.
func TestFamilyDeleteWaitsForGrandchild(t *testing.T) {
	gate := make(chan struct{})
	reap := sync.OnceFunc(func() { close(gate) })
	defer reap()
	start := func(o agent.Options) (agent.Agent, error) {
		a, err := fake.Start(o)
		if filepath.Base(o.Workspace) == "sub" {
			return gatedReap{a, gate}, err
		}
		return a, err
	}
	s, err := open(openStore(t), lifecycleConfig, 0, map[string]agent.Harness{"fake": {Start: start, Ask: fake.Ask}}, MCP{}, t.TempDir(), os.TempDir(), "", openrouter.NewMemory(""))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := connect(t, s)
	root := worktreeSession(t, c, addWorkspace(t, c, gitRepo(t)))
	owner := isolatedChild(t, s, c, root.SessionID)
	if owner.Worktree == "" {
		t.Fatal("child did not get its own checkout")
	}
	child := owner.SessionID
	leaf := attach(t, s, child).child(map[string]string{"name": "leaf", "title": "Leaf", "dir": "sub", "message": "wait 60000"}).SessionID
	params := map[string]string{"session_id": root.SessionID}
	request := c.send("session/destroy", params)
	c.update(root.SessionID, "parked")
	late := filepath.Join(owner.Worktree, "sub", "late.txt")
	if err := os.WriteFile(late, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if response := c.request("session/destroy", map[string]string{"session_id": leaf}); response.Error == nil || response.Error.Message != "session is being deleted" {
		t.Fatalf("overlapping delete returned %+v", response)
	}
	reap()
	unsaved(t, c.response(request), "worktree has uncommitted changes ("+owner.Worktree+")")
	for _, id := range []string{root.SessionID, child, leaf} {
		if state := listed(t, c, id).State; state != agent.StateParked {
			t.Fatalf("after refusal %s is %s, not parked", id, state)
		}
	}
	if err := os.Remove(late); err != nil {
		t.Fatal(err)
	}
	c.call("session/destroy", params)
	for _, id := range []string{leaf, child, root.SessionID} {
		if got := c.next(func(m message) bool { return m.Method == "session/destroyed" }).sessionID(); got != id {
			t.Fatalf("destroyed %s, want %s", got, id)
		}
	}
	if exists(root.Worktree) || exists(owner.Worktree) {
		t.Fatal("deleting the family left a worktree")
	}
}

// A session whose worktree folder was removed by hand starts in the worktree
// made again from the branch git's registration records, or, with the branch
// gone too, on a new branch from the workspace's HEAD.
// Delete clears the registration of a worktree whose folder, or whose whole
// worktree directory, was removed by hand.
func TestWorktreeDeleteAfterRemovedByHand(t *testing.T) {
	repo := gitRepo(t)
	worktrees := t.TempDir()
	st := openStore(t)
	s, _ := recordingServer(t, st, worktrees)
	c := connect(t, s)
	sub := addWorkspace(t, c, filepath.Join(repo, "sub"))

	sess := worktreeSession(t, c, sub)
	// A restart parks the session, so the next send starts it.
	s.Close()
	s, starts := recordingServer(t, st, worktrees)
	c = connect(t, s)
	// The registration git keeps for the removed folder names the branch,
	// renamed since the worktree was made.
	branch := "by-hand"
	runGit(t, "-C", sess.Worktree, "branch", "-m", branch)
	if err := os.RemoveAll(sess.Worktree); err != nil {
		t.Fatal(err)
	}
	c.call("session/send", map[string]string{"session_id": sess.SessionID, "text": "hi"})
	if got := startedIn(t, starts, sess.SessionID); got != sess.Directory {
		t.Fatalf("the session started in %s, not its worktree's %s", got, sess.Directory)
	}
	if got := runGit(t, "-C", sess.Worktree, "symbolic-ref", "--short", "HEAD"); got != branch {
		t.Fatalf("the worktree made again is on %s, not %s", got, branch)
	}
	if paths := registered(t, repo); len(paths) != 2 {
		t.Fatalf("git registers %v", paths)
	}
	c.idle(sess.SessionID)

	t.Log("with its branch gone too, it starts in the workspace")
	s.Close()
	if err := os.RemoveAll(sess.Worktree); err != nil {
		t.Fatal(err)
	}
	runGit(t, "-C", repo, "worktree", "prune")
	runGit(t, "-C", repo, "branch", "-D", branch)
	s, starts = recordingServer(t, st, worktrees)
	c = connect(t, s)
	c.call("session/send", map[string]string{"session_id": sess.SessionID, "text": "hi"})
	if got := startedIn(t, starts, sess.SessionID); got != sess.Directory {
		t.Fatalf("the session started in %s, not its worktree's %s", got, sess.Directory)
	}
	if got := runGit(t, "-C", sess.Worktree, "symbolic-ref", "--short", "HEAD"); got != worktreeBranch(sess.Worktree) {
		t.Fatalf("the worktree made without its branch is on %s, not a new %s", got, worktreeBranch(sess.Worktree))
	}
	c.idle(sess.SessionID)
	c.call("session/destroy", map[string]string{"session_id": sess.SessionID})

	t.Log("delete clears a registration whose folder was removed by hand")
	sess = worktreeSession(t, c, sub)
	if err := os.RemoveAll(sess.Worktree); err != nil {
		t.Fatal(err)
	}
	c.call("session/destroy", map[string]string{"session_id": sess.SessionID})
	if paths := registered(t, repo); len(paths) != 1 {
		t.Fatalf("git registers %v", paths)
	}

	t.Log("delete makes no folder for a registration whose parent folder is gone too")
	sess = worktreeSession(t, c, sub)
	if err := os.RemoveAll(worktrees); err != nil {
		t.Fatal(err)
	}
	c.call("session/destroy", map[string]string{"session_id": sess.SessionID})
	if paths := registered(t, repo); len(paths) != 1 {
		t.Fatalf("git registers %v", paths)
	}
	if _, err := os.Stat(worktrees); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("delete made %s again: %v", worktrees, err)
	}
}

// A deleting session cannot recreate a missing worktree through unarchive
// while destroy is still waiting for its processes to exit.
func TestWorktreeUnarchiveDuringDestroy(t *testing.T) {
	repo := gitRepo(t)
	gate := make(chan struct{})
	start := func(o agent.Options) (agent.Agent, error) {
		a, err := fake.Start(o)
		return gatedReap{a, gate}, err
	}
	s, err := open(openStore(t), worktreeConfig, 0, map[string]agent.Harness{"fake": {Start: start, Ask: fake.Ask}}, MCP{}, t.TempDir(), os.TempDir(), "", openrouter.NewMemory(""))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := connect(t, s)
	sess := worktreeSession(t, c, addWorkspace(t, c, filepath.Join(repo, "sub")))
	params := map[string]string{"session_id": sess.SessionID}
	destroy := c.send("session/destroy", params)
	c.update(sess.SessionID, "parked")
	if err := os.RemoveAll(sess.Worktree); err != nil {
		close(gate)
		t.Fatal(err)
	}
	response := c.request("session/unarchive", params)
	recreated := exists(sess.Worktree)
	close(gate)
	if response.Error == nil || response.Error.Message != "session is being deleted" {
		t.Fatalf("unarchive during deletion returned %+v", response)
	}
	if recreated {
		t.Fatal("unarchive recreated the deleting session's worktree")
	}
	if response := c.response(destroy); response.Error != nil {
		t.Fatalf("destroy returned %+v", response)
	}
	if exists(sess.Worktree) || len(registered(t, repo)) != 1 {
		t.Fatal("destroy left the worktree behind")
	}
}

func requireWorktreeRefusal(t *testing.T, response message, root string) {
	t.Helper()
	if response.Error == nil || response.Error.Code != operationFailed || !strings.Contains(response.Error.Message, root) {
		t.Fatalf("expected an operation failure naming %s, got result %s, error %+v", root, response.Result, response.Error)
	}
}

// Unarchive preserves the old files if they return after their registration
// and branch are gone. Moving them aside makes a fresh checkout possible.
func TestWorktreeUnarchiveStaleDirectory(t *testing.T) {
	repo := gitRepo(t)
	c := connect(t, worktreeServer(t, openStore(t), t.TempDir()))
	sess := worktreeSession(t, c, addWorkspace(t, c, repo))
	root, branch := sess.Worktree, "ox/"+sess.SessionID
	admin := runGit(t, "-C", root, "rev-parse", "--absolute-git-dir")
	pointer, err := os.ReadFile(filepath.Join(root, ".git"))
	if err != nil {
		t.Fatal(err)
	}
	files := map[string]string{"sub/file.txt": "local edits\n", "untracked.txt": "only copy\n"}
	writeFiles(t, root, files)
	files[".git"] = string(pointer)
	saved := filepath.Join(t.TempDir(), "saved")
	if err := os.Rename(root, saved); err != nil {
		t.Fatal(err)
	}
	params := map[string]string{"session_id": sess.SessionID}
	c.call("session/archive", params)
	runGit(t, "-C", repo, "branch", "-D", branch)
	if err := os.Rename(saved, root); err != nil {
		t.Fatal(err)
	}
	unregistered := func() {
		t.Helper()
		if _, err := os.Stat(admin); !errors.Is(err, fs.ErrNotExist) || len(registered(t, repo)) != 1 || len(oxBranches(t, repo)) != 0 {
			t.Fatal("expected no admin directory, registration, or branch for the stale checkout")
		}
	}
	unregistered()
	if err := exec.Command("git", "-C", root, "status", "--porcelain").Run(); err == nil {
		t.Fatal("git status succeeded in the stale directory")
	}
	requireWorktreeRefusal(t, c.request("session/unarchive", params), root)
	if !listed(t, c, sess.SessionID).Archived {
		t.Fatal("the stale checkout was made available")
	}
	unregistered()
	for name, want := range files {
		if got, err := os.ReadFile(filepath.Join(root, name)); err != nil || string(got) != want {
			t.Fatalf("stale %s holds %q, %v; want %q", name, got, err, want)
		}
	}

	if err := os.Rename(root, saved); err != nil {
		t.Fatal(err)
	}
	c.call("session/unarchive", params)
	if !slices.Contains(registered(t, repo), root) || listed(t, c, sess.SessionID).Archived {
		t.Fatal("retry did not restore and unarchive the session")
	}
	if got := runGit(t, "-C", root, "symbolic-ref", "--short", "HEAD"); got != branch {
		t.Fatalf("restored branch %s, want %s", got, branch)
	}
	if runGit(t, "-C", root, "rev-parse", "HEAD") != runGit(t, "-C", repo, "rev-parse", "HEAD") || runGit(t, "-C", root, "status", "--porcelain") != "" {
		t.Fatal("retry did not make a clean checkout at workspace HEAD")
	}
	if got, err := os.ReadFile(filepath.Join(saved, "untracked.txt")); err != nil || string(got) != files["untracked.txt"] {
		t.Fatalf("saved untracked file holds %q, %v", got, err)
	}
}

// A child-only unarchive must restore its containing worktree before it
// publishes success, even when an old unarchive left the parent's root absent.
func TestWorktreeChildUnarchiveRestoreFails(t *testing.T) {
	repo := gitRepo(t)
	s, _ := recordingServer(t, openStore(t), t.TempDir())
	c := connect(t, s)
	parent := worktreeSession(t, c, addWorkspace(t, c, filepath.Join(repo, "sub")))
	kid := attach(t, s, parent.SessionID).child(map[string]string{"name": "kid", "title": "Kid", "message": "hello"}).SessionID
	c.idle(kid)
	reportsTaken(t, c, parent.SessionID, map[string]int{kid: 1})
	params := map[string]string{"session_id": kid}
	c.call("session/archive", params)
	if err := os.RemoveAll(parent.Worktree); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(repo, ".worktreeinclude"), 0o700); err != nil {
		t.Fatal(err)
	}
	if response := c.request("session/unarchive", params); response.Error == nil || !strings.Contains(response.Error.Message, "worktreeinclude") {
		t.Fatalf("child unarchive returned %+v, not the restoration failure", response)
	}
	if !listed(t, c, kid).Archived || exists(parent.Worktree) {
		t.Fatal("failed child unarchive changed archive state or left a worktree")
	}
}

// File access acquires the same worktree as a start, including for sessions
// already unarchived before unarchive restored the directory itself.
func TestWorktreeFilesRestoreMissingDirectory(t *testing.T) {
	repo := gitRepo(t)
	c := connect(t, worktreeServer(t, openStore(t), t.TempDir()))
	sess := worktreeSession(t, c, addWorkspace(t, c, filepath.Join(repo, "sub")))
	c.call("session/archive", map[string]string{"session_id": sess.SessionID})
	c.call("session/unarchive", map[string]string{"session_id": sess.SessionID})
	for _, method := range []string{"session/list_folder", "session/read_file", "session/list_changes"} {
		if err := os.RemoveAll(sess.Worktree); err != nil {
			t.Fatal(err)
		}
		runGit(t, "-C", repo, "worktree", "prune")
		params := map[string]string{"session_id": sess.SessionID}
		if method == "session/read_file" {
			params["path"] = "file.txt"
		}
		c.call(method, params)
		if got := runGit(t, "-C", sess.Worktree, "symbolic-ref", "--short", "HEAD"); got != worktreeBranch(sess.Worktree) {
			t.Fatalf("%s restored branch %s", method, got)
		}
		if got := listed(t, c, sess.SessionID); got.Archived || got.State != agent.StateParked {
			t.Fatalf("%s changed the session state: %+v", method, got)
		}
	}

	other := worktreeSession(t, c, addWorkspace(t, c, repo))
	pointer, err := os.ReadFile(filepath.Join(other.Worktree, ".git"))
	if err != nil {
		t.Fatal(err)
	}
	paths, branches := registered(t, repo), oxBranches(t, repo)
	refused := func() {
		t.Helper()
		requireWorktreeRefusal(t, c.request("session/read_file", map[string]string{"session_id": sess.SessionID, "path": "file.txt"}), sess.Worktree)
		if got := listed(t, c, sess.SessionID); got.Archived || got.State != agent.StateParked {
			t.Fatalf("read_file changed the session state: %+v", got)
		}
		if !slices.Equal(registered(t, repo), paths) || !slices.Equal(oxBranches(t, repo), branches) {
			t.Fatal("read_file changed a registration or branch")
		}
	}
	if err := os.Remove(filepath.Join(sess.Worktree, ".git")); err != nil {
		t.Fatal(err)
	}
	refused()
	writeFiles(t, sess.Worktree, map[string]string{".git": string(pointer)})
	runGit(t, "-C", sess.Worktree, "rev-parse", "--absolute-git-dir") // recognizable, but registered elsewhere
	refused()

	if err := os.Rename(sess.Worktree, filepath.Join(t.TempDir(), "saved")); err != nil {
		t.Fatal(err)
	}
	missing := filepath.Join(t.TempDir(), "missing")
	if err := os.Symlink(missing, sess.Worktree); err != nil {
		t.Fatal(err)
	}
	refused()
	if target, err := os.Readlink(sess.Worktree); err != nil || target != missing {
		t.Fatalf("dangling link changed: %q, %v", target, err)
	}
	if err := os.Remove(sess.Worktree); err != nil {
		t.Fatal(err)
	}
	foreign := newGitRepo(t)
	runGit(t, "-C", foreign, "worktree", "add", "--detach", sess.Worktree)
	refused()
	if !slices.Contains(registered(t, foreign), sess.Worktree) {
		t.Fatal("read_file removed another repository's checkout")
	}
}

// A parent and child acquiring the same missing worktree both see the
// included files, even if one reads after git has made the folder.
func TestWorktreeFilesDuringRestore(t *testing.T) {
	repo := gitRepo(t)
	for name, text := range map[string]string{"sub/local.log": "log\n", ".worktreeinclude": "sub/*.log\n"} {
		if err := os.WriteFile(filepath.Join(repo, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	s := worktreeServer(t, openStore(t), t.TempDir())
	c := connect(t, s)
	parent := worktreeSession(t, c, addWorkspace(t, c, filepath.Join(repo, "sub")))
	kid := attach(t, s, parent.SessionID).child(map[string]string{"name": "kid", "title": "Kid", "message": "hello"}).SessionID
	c.idle(kid)
	reportsTaken(t, c, parent.SessionID, map[string]int{kid: 1})
	if err := os.RemoveAll(parent.Worktree); err != nil {
		t.Fatal(err)
	}
	runGit(t, "-C", repo, "worktree", "prune")

	open, waiting := gitGate(t, "--ignored")
	restoreID := c.send("session/list_folder", map[string]string{"session_id": parent.SessionID})
	waiting(1)
	if !exists(filepath.Join(parent.Directory, "file.txt")) || exists(filepath.Join(parent.Directory, "local.log")) {
		t.Fatal("expected the committed file but not the included file during checkout")
	}
	if ready, err := worktreeMade(repo, parent.Worktree); ready || err != nil {
		t.Fatalf("partial checkout reported ready=%t, err=%v", ready, err)
	}
	kidID := c.send("session/list_folder", map[string]string{"session_id": kid})
	open()
	for _, id := range []string{restoreID, kidID} {
		r := c.response(id)
		var listed struct{ Entries []folderEntry }
		if r.Error != nil || json.Unmarshal(r.Result, &listed) != nil {
			t.Fatalf("list_folder returned %s, %+v", r.Result, r.Error)
		}
		// Entries come in directory order, which only some file systems sort.
		slices.SortFunc(listed.Entries, func(a, b folderEntry) int { return strings.Compare(a.Name, b.Name) })
		if want := []folderEntry{{"file.txt", false}, {"local.log", false}}; !slices.Equal(listed.Entries, want) {
			t.Fatalf("list_folder returned %s", r.Result)
		}
	}
	if ready, err := worktreeMade(repo, parent.Worktree); !ready || err != nil {
		t.Fatalf("restored checkout reported ready=%t, err=%v", ready, err)
	}
}

func requireArchiveWarning(t *testing.T, response message, parts ...string) {
	t.Helper()
	var result struct {
		Warning string `json:"worktree_warning"`
	}
	if response.Error != nil || json.Unmarshal(response.Result, &result) != nil {
		t.Fatalf("expected a successful archive with a cleanup warning, got %s, %+v", response.Result, response.Error)
	}
	for _, part := range parts {
		if !strings.Contains(result.Warning, part) {
			t.Fatalf("warning %q does not include %q", result.Warning, part)
		}
	}
}

func TestWorktreeArchivePartialRemoval(t *testing.T) {
	repo := gitRepo(t)
	c := connect(t, worktreeServer(t, openStore(t), t.TempDir()))
	sess := worktreeSession(t, c, addWorkspace(t, c, repo))
	root := sess.Worktree
	params := map[string]string{"session_id": sess.SessionID}
	runGit(t, "-C", root, "branch", "-m", "kept")
	locked := filepath.Join(root, "locked.log")
	if err := os.Mkdir(locked, 0o700); err != nil {
		t.Fatal(err)
	}
	writeFiles(t, locked, map[string]string{"sentinel": "keep me"})
	t.Cleanup(func() { _ = os.Chmod(locked, 0o700) })
	if err := os.Chmod(locked, 0); err != nil {
		t.Fatal(err)
	}
	if _, err := os.ReadDir(locked); err == nil {
		t.Skip("test user can read mode-000 directories")
	} else if !errors.Is(err, fs.ErrPermission) {
		t.Fatal(err)
	}

	requireArchiveWarning(t, c.request("session/archive", params), root, "remove worktree", "move the entire folder")
	if !listed(t, c, sess.SessionID).Archived {
		t.Fatal("archive warning left the session active")
	}
	if err := os.Chmod(locked, 0o700); err != nil {
		t.Fatal(err)
	}
	runGit(t, "-C", repo, "rev-parse", "--verify", "refs/heads/kept")
	if !slices.Contains(registered(t, repo), root) {
		requireWorktreeRefusal(t, c.request("session/unarchive", params), root)
	}
	saved := filepath.Join(t.TempDir(), "saved")
	if err := os.Rename(root, saved); err != nil {
		t.Fatal(err)
	}
	// Discard must not remove another repository's checkout or record its branch.
	foreign := gitRepo(t)
	runGit(t, "-C", foreign, "worktree", "add", "-b", "other", root)
	requireArchiveWarning(t, c.request("session/archive", map[string]any{"session_id": sess.SessionID, "discard_changes": true}), root, "move the entire folder")
	runGit(t, "-C", foreign, "worktree", "remove", root)
	c.call("session/unarchive", params)
	if got := runGit(t, "-C", root, "symbolic-ref", "--short", "HEAD"); got != "kept" {
		t.Fatalf("restored branch %s, want kept", got)
	}
	if got, err := os.ReadFile(filepath.Join(saved, "locked.log", "sentinel")); err != nil || string(got) != "keep me" {
		t.Fatalf("preserved sentinel: %q, %v", got, err)
	}
}

func TestWorktreeArchiveLateChanges(t *testing.T) {
	for _, path := range []string{"rpc", "mcp"} {
		t.Run(path, func(t *testing.T) { archiveLateChanges(t, path) })
	}
}

func archiveLateChanges(t *testing.T, path string) {
	t.Helper()
	gate := make(chan struct{})
	start := func(o agent.Options) (agent.Agent, error) {
		a, err := fake.Start(o)
		return gatedReap{a, gate}, err
	}
	s, err := open(openStore(t), worktreeConfig, 0, map[string]agent.Harness{"fake": {Start: start, Ask: fake.Ask}}, MCP{}, t.TempDir(), os.TempDir(), "", openrouter.NewMemory(""))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	release := sync.OnceFunc(func() { close(gate) })
	defer release()
	c := connect(t, s)
	sess := worktreeSession(t, c, addWorkspace(t, c, gitRepo(t)))
	var caller *client
	if path == "mcp" {
		caller = attach(t, s, sess.SessionID)
		child := isolatedChild(t, s, c, sess.SessionID)
		sess = listed(t, c, child.SessionID)
	}
	params := map[string]string{"session_id": sess.SessionID}
	var request string
	if caller == nil {
		request = c.send("session/archive", params)
	} else {
		request = caller.send("tools/call", map[string]any{"name": "archive_session", "arguments": params})
	}
	c.next(func(m message) bool { return m.Method == "session/archived" && m.sessionID() == sess.SessionID })
	writeFiles(t, sess.Worktree, map[string]string{"late.txt": "save me"})
	release()
	if caller == nil {
		requireArchiveWarning(t, c.response(request), sess.Worktree, "uncommitted changes", "unarchive", "save")
	} else if text, refused := caller.toolResult("archive_session", caller.response(request).Result); refused || !strings.HasPrefix(text, "Archived "+sess.SessionID+".") || !strings.Contains(text, sess.Worktree) || !strings.Contains(text, "uncommitted changes") {
		t.Fatalf("archive warning: %q, refused=%v", text, refused)
	}
	if !listed(t, c, sess.SessionID).Archived {
		t.Fatal("late changes prevented archive")
	}
	c.call("session/unarchive", params)
	if got, err := os.ReadFile(filepath.Join(sess.Worktree, "late.txt")); err != nil || string(got) != "save me" {
		t.Fatalf("unarchived late.txt: %q, %v", got, err)
	}
}

// Archiving a top-level worktree session removes its folder, keeps its
// branch, and archives its child; a child archived alone leaves the folder. A
// worktree with unsaved work is refused, unless the archive discards it. A
// start makes the worktree again from its branch, once, with the files
// .worktreeinclude lists.
func TestWorktreeArchive(t *testing.T) {
	repo := gitRepo(t)
	for name, text := range map[string]string{".env": "secret\n", ".worktreeinclude": ".env\n"} {
		if err := os.WriteFile(filepath.Join(repo, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	s, starts := recordingServer(t, openStore(t), t.TempDir())
	c := connect(t, s)
	parent := worktreeSession(t, c, addWorkspace(t, c, filepath.Join(repo, "sub")))
	branch := worktreeBranch(parent.Worktree)
	c.call("session/send", map[string]string{"session_id": parent.SessionID, "text": "parent"})
	c.idle(parent.SessionID)
	kid := attach(t, s, parent.SessionID).child(map[string]string{"name": "kid", "title": "Kid", "message": "hello"}).SessionID
	c.idle(kid)
	reportsTaken(t, c, parent.SessionID, map[string]int{kid: 1})
	archive := func(id string, discard bool) message {
		t.Helper()
		params := map[string]any{"session_id": id}
		if discard {
			params["discard_changes"] = true
		}
		return c.request("session/archive", params)
	}
	removed := func() {
		t.Helper()
		if exists(parent.Worktree) {
			t.Fatal("the worktree folder remains")
		}
		if paths := registered(t, repo); len(paths) != 1 {
			t.Fatalf("git registers %v", paths)
		}
		if branches := oxBranches(t, repo); !slices.Equal(branches, []string{branch}) {
			t.Fatalf("branches %v, not the worktree's %s", branches, branch)
		}
		if !listed(t, c, parent.SessionID).Archived || !listed(t, c, kid).Archived {
			t.Fatal("the family is not archived")
		}
	}

	t.Log("a child archived alone leaves the folder")
	cleanArchive := func(response message) {
		t.Helper()
		if response.Error != nil || string(response.Result) != "{}" {
			t.Fatalf("expected a clean archive, got %s, %+v", response.Result, response.Error)
		}
	}
	cleanArchive(archive(kid, false))
	if !exists(parent.Worktree) {
		t.Fatal("archiving the child removed the worktree folder")
	}
	c.call("session/unarchive", map[string]string{"session_id": kid})

	t.Log("a worktree with uncommitted changes is not archived")
	untracked := filepath.Join(parent.Directory, "untracked.txt")
	if err := os.WriteFile(untracked, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	unsaved(t, archive(parent.SessionID, false), "worktree has uncommitted changes")
	if !exists(untracked) || listed(t, c, parent.SessionID).Archived || listed(t, c, kid).Archived {
		t.Fatal("a refused archive changed the session or its worktree")
	}

	t.Log("an archive that discards the changes removes the folder")
	watcher := connect(t, s)
	// Establish the observer before the archive announcement.
	watcher.call("workspace/list", map[string]any{})
	archiveID := c.send("session/archive", map[string]any{"session_id": parent.SessionID, "discard_changes": true})
	watcher.next(func(m message) bool { return m.Method == "session/archived" && m.sessionID() == kid })
	// A file request for an archived child must be refused without acquiring
	// its parent's directory, even while the archive is still removing it.
	folderID := watcher.send("session/list_folder", map[string]string{"session_id": kid})
	changesID := watcher.send("session/list_changes", map[string]string{"session_id": kid})
	fileID := watcher.send("session/read_file", map[string]string{"session_id": kid, "path": "file.txt"})
	cleanArchive(c.response(archiveID))
	for _, id := range []string{folderID, changesID, fileID} {
		if response := watcher.response(id); response.Error == nil || response.Error.Code != operationFailed || response.Error.Message != "session is archived" {
			t.Fatalf("reading the archived child's files returned %+v", response)
		}
	}
	removed()

	t.Log("unarchive restores the worktree before publishing the family, without starting the harness")
	unarchiveID := c.send("session/unarchive", map[string]string{"session_id": parent.SessionID})
	watcher.next(func(m message) bool { return m.Method == "session/unarchived" && m.sessionID() == kid })
	if !exists(parent.Worktree) || !exists(parent.Directory) {
		t.Fatal("the unarchived family has no directory")
	}
	if response := c.response(unarchiveID); response.Error != nil {
		t.Fatalf("unarchiving returned %+v", response.Error)
	}
	if got := runGit(t, "-C", parent.Worktree, "symbolic-ref", "--short", "HEAD"); got != branch {
		t.Fatalf("the worktree made again is on %s, not %s", got, branch)
	}
	if got, err := os.ReadFile(filepath.Join(parent.Worktree, ".env")); err != nil || string(got) != "secret\n" {
		t.Fatalf("the worktree made again has .env %q, %v", got, err)
	}
	for _, id := range []string{parent.SessionID, kid} {
		if session := listed(t, c, id); session.Archived || session.State != agent.StateParked {
			t.Fatalf("unarchived session is %+v", session)
		}
		c.call("session/list_folder", map[string]string{"session_id": id})
		c.call("session/list_changes", map[string]string{"session_id": id})
		c.call("session/read_file", map[string]string{"session_id": id, "path": "file.txt"})
	}
	c.call("session/send", map[string]string{"session_id": parent.SessionID, "text": "back"})
	if got := startedIn(t, starts, parent.SessionID); got != parent.Directory {
		t.Fatalf("the session started in %s, not its worktree's %s", got, parent.Directory)
	}
	c.idle(parent.SessionID)

	t.Log("a clean worktree is archived without discarding")
	cleanArchive(archive(parent.SessionID, false))
	removed()

	t.Log("a parent and child started at once use the restored worktree")
	c.call("session/unarchive", map[string]string{"session_id": parent.SessionID})
	sends := []string{
		c.send("session/send", map[string]string{"session_id": parent.SessionID, "text": "both"}),
		c.send("session/send", map[string]string{"session_id": kid, "text": "both"}),
	}
	for _, id := range sends {
		if response := c.response(id); response.Error != nil {
			t.Fatalf("session/send returned %+v", response.Error)
		}
	}
	for _, id := range []string{parent.SessionID, kid} {
		if got := startedIn(t, starts, id); got != parent.Directory {
			t.Fatalf("session %s started in %s, not the worktree's %s", id, got, parent.Directory)
		}
	}
	if paths := registered(t, repo); len(paths) != 2 {
		t.Fatalf("git registers %v", paths)
	}
}

// Shared descendants borrow their containing owner's checkout. Subtree
// operations affect both owners only when the top-level session is targeted.
func TestArchiveOwnedChildWorktree(t *testing.T) {
	repo := gitRepo(t)
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	st := openStore(t)
	parent, child, leaf := fakeSession("parent"), fakeSession("child"), fakeSession("leaf")
	parent.Worktree, child.Worktree = filepath.Join(base, "parent"), filepath.Join(base, "child")
	parent.Directory, child.Directory = filepath.Join(parent.Worktree, "sub"), filepath.Join(child.Worktree, "sub")
	leaf.Directory = child.Directory
	child.Child = &store.Child{ParentID: parent.ID, Name: "child", Title: "Child"}
	leaf.Child = &store.Child{ParentID: child.ID, Name: "leaf", Title: "Leaf"}
	storeParked(t, st, filepath.Join(repo, "sub"), parent, child, leaf)
	s, starts := recordingServer(t, st, base)
	c := connect(t, s)
	params := func(id string) map[string]string { return map[string]string{"session_id": id} }
	// Acquiring the leaf first restores its owner's missing source, then its
	// owner; neither checkout is named after the borrowing session.
	c.call("session/list_folder", params(leaf.ID))
	runGit(t, "-C", child.Worktree, "branch", "-m", "retained")
	writeFiles(t, child.Directory, map[string]string{"file.txt": "child's work"})
	runGit(t, "-C", child.Worktree, "commit", "-qam", "owned work")
	c.call("session/archive", params(child.ID))
	if exists(child.Worktree) || !exists(parent.Worktree) || listed(t, c, parent.ID).Archived || !listed(t, c, leaf.ID).Archived {
		t.Fatal("child archive affected wrong checkouts or flags")
	}
	c.call("session/unarchive", params(child.ID))
	writeFiles(t, child.Directory, map[string]string{"unsaved": "unsaved"})
	for _, method := range []string{"session/archive", "session/destroy"} {
		unsaved(t, c.request(method, params(parent.ID)), "worktree has uncommitted changes ("+child.Worktree+")")
		if listed(t, c, parent.ID).Archived || listed(t, c, child.ID).Archived || !exists(parent.Worktree) || !exists(child.Worktree) {
			t.Fatal("refusal changed family")
		}
	}
	c.call("session/archive", map[string]any{"session_id": parent.ID, "discard_changes": true})
	if exists(parent.Worktree) || exists(child.Worktree) {
		t.Fatal("family archive left a checkout")
	}
	// The second restore fails after the first succeeds. All flags stay set.
	if err := os.Mkdir(child.Worktree, 0o700); err != nil {
		t.Fatal(err)
	}
	requireWorktreeRefusal(t, c.request("session/unarchive", params(parent.ID)), child.Worktree)
	for _, m := range []*store.Session{parent, child, leaf} {
		if !listed(t, c, m.ID).Archived {
			t.Fatalf("exposed %s before restore", m.ID)
		}
	}
	if !exists(parent.Worktree) {
		t.Fatal("lost successful restore")
	}
	if err := os.Remove(child.Worktree); err != nil {
		t.Fatal(err)
	}
	request := c.send("session/unarchive", params(parent.ID))
	c.next(func(m message) bool { return m.Method == "session/unarchived" && m.sessionID() == parent.ID })
	if data, err := os.ReadFile(filepath.Join(leaf.Directory, "file.txt")); err != nil || string(data) != "child's work" || runGit(t, "-C", child.Worktree, "branch", "--show-current") != "retained" {
		t.Fatal("did not restore child's saved branch before unarchive")
	}
	if r := c.response(request); r.Error != nil {
		t.Fatal(r.Error)
	}
	select {
	case start := <-starts:
		t.Fatalf("started harness: %v", start)
	default:
	}
	// Delete may remove the child successfully before Git refuses its
	// parent. The still-listed child must resume on the branch it owned.
	runGit(t, "-C", repo, "worktree", "lock", parent.Worktree)
	if r := c.request("session/destroy", params(parent.ID)); r.Error == nil || exists(child.Worktree) || !exists(parent.Worktree) {
		t.Fatalf("partial deletion: %+v", r)
	}
	for _, m := range []*store.Session{parent, child, leaf} {
		if got := listed(t, c, m.ID); got.State != agent.StateParked {
			t.Fatalf("partial deletion left %+v", got)
		}
	}
	c.call("session/list_folder", params(leaf.ID))
	if got := runGit(t, "-C", child.Worktree, "branch", "--show-current"); got != "retained" {
		t.Fatalf("restored %q after partial deletion", got)
	}
}

// A worktree whose branch was renamed is made again from the renamed branch,
// which its archive stores through a restart.
func TestWorktreeArchiveRenamedBranch(t *testing.T) {
	repo := gitRepo(t)
	st, worktrees := openStore(t), t.TempDir()
	s, _ := recordingServer(t, st, worktrees)
	c := connect(t, s)
	sess := worktreeSession(t, c, addWorkspace(t, c, filepath.Join(repo, "sub")))
	c.call("session/send", map[string]string{"session_id": sess.SessionID, "text": "hi"})
	c.idle(sess.SessionID)
	runGit(t, "-C", sess.Worktree, "branch", "-m", "renamed")
	// A tag with the same name makes Git abbreviate this branch as heads/renamed.
	runGit(t, "-C", repo, "tag", "renamed")
	c.call("session/archive", map[string]string{"session_id": sess.SessionID})
	if exists(sess.Worktree) {
		t.Fatal("the worktree folder remains")
	}
	s.Close()

	s, starts := recordingServer(t, st, worktrees)
	c = connect(t, s)
	c.call("session/unarchive", map[string]string{"session_id": sess.SessionID})
	if got := runGit(t, "-C", sess.Worktree, "symbolic-ref", "HEAD"); got != "refs/heads/renamed" {
		t.Fatalf("the worktree made again is on %s, not the renamed branch", got)
	}
	c.call("session/send", map[string]string{"session_id": sess.SessionID, "text": "back"})
	if got := startedIn(t, starts, sess.SessionID); got != sess.Directory {
		t.Fatalf("the session started in %s, not its worktree's %s", got, sess.Directory)
	}
}

// Archive saves the branch from Git's registration even if the folder was
// removed by hand. After a restart only the saved branch can restore the worktree.
func TestWorktreeArchiveRenamedBranchAfterRemovedByHand(t *testing.T) {
	repo := gitRepo(t)
	st, worktrees := openStore(t), t.TempDir()
	s := worktreeServer(t, st, worktrees)
	c := connect(t, s)
	sess := worktreeSession(t, c, addWorkspace(t, c, filepath.Join(repo, "sub")))
	runGit(t, "-C", sess.Worktree, "branch", "-m", "renamed")
	runGit(t, "-C", sess.Worktree, "commit", "--allow-empty", "-qm", "worktree work")
	commit := runGit(t, "-C", sess.Worktree, "rev-parse", "HEAD")
	if err := os.RemoveAll(sess.Worktree); err != nil {
		t.Fatal(err)
	}
	params := map[string]string{"session_id": sess.SessionID}
	c.call("session/archive", params)
	if paths := registered(t, repo); slices.Contains(paths, sess.Worktree) {
		t.Fatalf("git still registers the removed worktree: %v", paths)
	}
	s.Close()

	c = connect(t, worktreeServer(t, st, worktrees))
	c.call("session/unarchive", params)
	if got := runGit(t, "-C", sess.Worktree, "symbolic-ref", "--short", "HEAD"); got != "renamed" {
		t.Fatalf("the restored worktree is on %s, not renamed", got)
	}
	if got := runGit(t, "-C", sess.Worktree, "rev-parse", "HEAD"); got != commit {
		t.Fatalf("the restored worktree has commit %s, want %s", got, commit)
	}
}

// A workspace that is a submodule's folder, uninitialized, as git leaves it in
// a new worktree, runs in the worktree's empty copy of it.
func TestWorktreeSubmoduleWorkspace(t *testing.T) {
	repo := gitRepo(t)
	runGit(t, "-C", repo, "update-index", "--add", "--cacheinfo", "160000,1234567890123456789012345678901234567890,mod")
	runGit(t, "-C", repo, "commit", "-q", "-m", "submodule")
	if err := os.Mkdir(filepath.Join(repo, "mod"), 0o700); err != nil {
		t.Fatal(err)
	}
	c := connect(t, worktreeServer(t, openStore(t), t.TempDir()))
	sess := worktreeSession(t, c, addWorkspace(t, c, filepath.Join(repo, "mod")))
	if sess.Directory != filepath.Join(sess.Worktree, "mod") {
		t.Fatalf("the session's directory is %s, not the worktree's mod", sess.Directory)
	}
	if entries, err := os.ReadDir(sess.Directory); err != nil || len(entries) != 0 {
		t.Fatalf("the worktree's mod holds %v, %v", entries, err)
	}
}

// A worktree made again from its branch whose .worktreeinclude files cannot be
// copied fails the unarchive, is removed, and keeps its branch and archive state.
func TestWorktreeRestoreCopyFails(t *testing.T) {
	repo := gitRepo(t)
	c := connect(t, worktreeServer(t, openStore(t), t.TempDir()))
	sess := worktreeSession(t, c, addWorkspace(t, c, filepath.Join(repo, "sub")))
	c.call("session/archive", map[string]string{"session_id": sess.SessionID})
	if exists(sess.Worktree) {
		t.Fatal("the worktree folder remains")
	}
	if err := os.Mkdir(filepath.Join(repo, ".worktreeinclude"), 0o700); err != nil {
		t.Fatal(err)
	}
	if response := c.request("session/unarchive", map[string]string{"session_id": sess.SessionID}); response.Error == nil ||
		!strings.Contains(response.Error.Message, "worktreeinclude") {
		t.Fatalf("unarchiving session %s returned %+v, not the copy's failure", sess.SessionID, response.Error)
	}
	if !listed(t, c, sess.SessionID).Archived {
		t.Fatal("a failed unarchive made the session available")
	}
	if exists(sess.Worktree) {
		t.Fatal("the worktree folder remains")
	}
	if paths := registered(t, repo); len(paths) != 1 {
		t.Fatalf("git registers %v", paths)
	}
	if branches := oxBranches(t, repo); !slices.Equal(branches, []string{worktreeBranch(sess.Worktree)}) {
		t.Fatalf("branches %v, not the worktree's", branches)
	}
}

// Archiving a session whose repository was moved archives it, keeps its
// worktree folder, and replies with the reason the removal failed.
func TestWorktreeArchiveMovedRepository(t *testing.T) {
	repo := gitRepo(t)
	s := worktreeServer(t, openStore(t), t.TempDir())
	c := connect(t, s)
	sess := worktreeSession(t, c, addWorkspace(t, c, filepath.Join(repo, "sub")))
	kid := attach(t, s, sess.SessionID).child(map[string]string{"name": "kid", "title": "Kid", "message": "hello"}).SessionID
	reportsTaken(t, c, sess.SessionID, map[string]int{kid: 1})
	if err := os.Rename(repo, filepath.Join(filepath.Dir(repo), "moved")); err != nil {
		t.Fatal(err)
	}
	response := c.request("session/archive", map[string]string{"session_id": sess.SessionID})
	requireArchiveWarning(t, response, sess.Worktree, "resolve .git")
	if !listed(t, c, sess.SessionID).Archived || !listed(t, c, kid).Archived {
		t.Fatal("the family is not archived")
	}
	if got, err := os.ReadFile(filepath.Join(sess.Directory, "file.txt")); err != nil || string(got) != "committed\n" {
		t.Fatalf("worktree file: %q, %v", got, err)
	}
	requireWorktreeRefusal(t, c.request("session/unarchive", map[string]string{"session_id": sess.SessionID}), sess.Worktree)
	if !listed(t, c, sess.SessionID).Archived || !listed(t, c, kid).Archived {
		t.Fatal("unarchive made the family available in a broken checkout")
	}
}

// Delete removes the worktree folder of a session whose repository was moved,
// and the moved repository keeps the worktree's branch.
func TestWorktreeDeleteMovedRepository(t *testing.T) {
	repo := gitRepo(t)
	c := connect(t, worktreeServer(t, openStore(t), t.TempDir()))
	sess := worktreeSession(t, c, addWorkspace(t, c, filepath.Join(repo, "sub")))
	moved := filepath.Join(filepath.Dir(repo), "moved")
	if err := os.Rename(repo, moved); err != nil {
		t.Fatal(err)
	}
	if response := c.request("session/destroy", map[string]string{"session_id": sess.SessionID}); response.Error != nil {
		t.Fatalf("deleting a session of a moved repository returned %+v", response.Error)
	}
	if sessions := allListed(t, c); len(sessions) != 0 {
		t.Fatalf("listed %+v", sessions)
	}
	if exists(sess.Worktree) {
		t.Fatal("the worktree folder remains")
	}
	if branches := oxBranches(t, moved); !slices.Equal(branches, []string{worktreeBranch(sess.Worktree)}) {
		t.Fatalf("branches %v, not the worktree's", branches)
	}
}

// Archive keeps an unverifiable checkout if its workspace folder is gone,
// but explicit Delete removes it and keeps its branch.
func TestWorktreeCleanupAfterWorkspaceRemoved(t *testing.T) {
	repo := gitRepo(t)
	workspace := filepath.Join(repo, "sub")
	c := connect(t, worktreeServer(t, openStore(t), t.TempDir()))
	sess := worktreeSession(t, c, addWorkspace(t, c, workspace))
	if err := os.RemoveAll(workspace); err != nil {
		t.Fatal(err)
	}
	params := map[string]string{"session_id": sess.SessionID}
	requireArchiveWarning(t, c.request("session/archive", params), sess.Worktree, workspace)
	if !slices.Contains(registered(t, repo), sess.Worktree) || !listed(t, c, sess.SessionID).Archived {
		t.Fatal("archive did not keep the unverifiable checkout")
	}
	c.call("session/unarchive", params)
	c.call("session/destroy", params)
	if _, err := os.Stat(sess.Worktree); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("the worktree folder remains: %v", err)
	}
	if paths := registered(t, repo); len(paths) != 1 {
		t.Fatalf("git registers %v", paths)
	}
	if branches := oxBranches(t, repo); len(branches) != 1 || branches[0] != "ox/"+filepath.Base(sess.Worktree) {
		t.Fatalf("branches %v, not the worktree's", branches)
	}
}

// A delete whose row delete fails after the removal leaves the session, and
// a repeated delete finishes it.
func TestWorktreeDeleteRepeated(t *testing.T) {
	repo := gitRepo(t)
	path := filepath.Join(t.TempDir(), "ox.db")
	st, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	c := connect(t, worktreeServer(t, st, t.TempDir()))
	sess := worktreeSession(t, c, addWorkspace(t, c, filepath.Join(repo, "sub")))
	logged := &lockedBuffer{}
	log.SetOutput(logged)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })

	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`CREATE TRIGGER refuse BEFORE DELETE ON sessions BEGIN SELECT RAISE(ABORT, 'refused'); END`); err != nil {
		t.Fatal(err)
	}
	if response := c.request("session/destroy", map[string]string{"session_id": sess.SessionID}); response.Error == nil {
		t.Fatal("a delete whose row delete failed succeeded")
	}
	listed(t, c, sess.SessionID)
	if got := logged.String(); !strings.Contains(got, "session "+sess.SessionID+": delete:") || !strings.Contains(got, "refused") {
		t.Errorf("a refused row delete logged %q", got)
	}
	if _, err := db.Exec(`DROP TRIGGER refuse`); err != nil {
		t.Fatal(err)
	}
	c.call("session/destroy", map[string]string{"session_id": sess.SessionID})
	if sessions := allListed(t, c); len(sessions) != 0 {
		t.Fatalf("listed %+v", sessions)
	}
	if paths := registered(t, repo); len(paths) != 1 {
		t.Fatalf("git registers %v", paths)
	}
}

// A session keeps its worktree through a restart with another worktree
// directory, and deleting it then removes the worktree.
func TestWorktreeAfterRestart(t *testing.T) {
	repo := gitRepo(t)
	st := openStore(t)
	s := worktreeServer(t, st, t.TempDir())
	c := connect(t, s)
	open, waiting := gitGate(t, "worktree add")
	workspace := addWorkspace(t, c, filepath.Join(repo, "sub"))
	// A local session created during the worktree session's first checkout
	// joins the list after it.
	var created struct {
		SessionID string `json:"session_id"`
	}
	json.Unmarshal(c.call("session/create", createParams(workspace)), &created)
	waiting(1)
	local := createParams(workspace)
	local["worktree"] = false
	c.call("session/create", local)
	open()
	c.idle(created.SessionID)
	sess := listed(t, c, created.SessionID)
	if sess.Worktree == "" {
		t.Fatalf("session %s was created without a worktree", sess.SessionID)
	}
	kid := isolatedChild(t, s, c, sess.SessionID)
	if kid.Worktree == "" {
		t.Fatal("child did not get its own checkout")
	}
	kidParams := map[string]string{"session_id": kid.SessionID}
	runGit(t, "-C", kid.Worktree, "branch", "-m", "child-retained")
	c.call("session/archive", kidParams)
	// A restart parks the sessions; they keep where they work.
	samePlace := func(a, b listedEntry) bool {
		return a.SessionID == b.SessionID && a.Directory == b.Directory && a.Worktree == b.Worktree && a.Archived == b.Archived
	}
	before := allListed(t, c)
	if len(before) != 3 || !samePlace(before[0], sess) {
		t.Fatalf("listed %+v, with the worktree session %+v not first", before, sess)
	}
	s.Close()

	c = connect(t, worktreeServer(t, st, t.TempDir()))
	if after := allListed(t, c); !slices.EqualFunc(after, before, samePlace) {
		t.Fatalf("after a restart the sessions were listed %+v, not %+v", after, before)
	}
	c.call("session/unarchive", kidParams)
	if branch := runGit(t, "-C", kid.Worktree, "branch", "--show-current"); branch != "child-retained" {
		t.Fatalf("after restart the child restored branch %q, not child-retained", branch)
	}
	c.call("session/destroy", map[string]string{"session_id": sess.SessionID})
	if exists(sess.Worktree) || exists(kid.Worktree) {
		t.Fatal("an owned worktree remains")
	}
}

// A session created without a worktree has none, and deletes without git.
func TestSessionWithoutWorktree(t *testing.T) {
	c := connect(t, worktreeServer(t, openStore(t), t.TempDir()))
	workspace := t.TempDir()
	params := createParams(addWorkspace(t, c, workspace))
	delete(params, "worktree")
	var created struct {
		SessionID string `json:"session_id"`
	}
	json.Unmarshal(c.call("session/create", params), &created)
	var announced map[string]any
	json.Unmarshal(c.next(func(m message) bool { return m.Method == "session/created" }).Params, &announced)
	if _, ok := announced["worktree"]; ok {
		t.Fatalf("session/created carried a worktree: %v", announced)
	}
	if sess := listed(t, c, created.SessionID); sess.Worktree != "" {
		t.Fatalf("listed %+v", sess)
	}
	t.Setenv("PATH", t.TempDir())
	c.call("session/destroy", map[string]string{"session_id": created.SessionID})
	if got := allListed(t, c); len(got) != 0 {
		t.Errorf("listed after destroy: %+v", got)
	}
	if _, err := os.Stat(workspace); err != nil {
		t.Errorf("the workspace is gone: %v", err)
	}
}
