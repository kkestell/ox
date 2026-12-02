package server

import (
	"encoding/json"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/kkestell/ox/internal/config"
	"github.com/kkestell/ox/internal/store"
)

// A session's directory is listed and read through its root, which nothing
// leads outside of.
func TestSessionFiles(t *testing.T) {
	dir, outside := t.TempDir(), t.TempDir()
	for _, folder := range []string{"src", "src/nested", ".git", "empty"} {
		if err := os.Mkdir(filepath.Join(dir, folder), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	files := map[string]string{
		".DS_Store": "", ".gitignore": "ignored.log\n", "src/main.go": "package main\n",
		"bin.dat": "a\x00b", "big.txt": strings.Repeat("x", 1<<20+1), "latin1.txt": "caf\xe9",
	}
	for name, content := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(outside, "secret"), []byte("secret\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(filepath.Join(dir, "pipe"), 0o644); err != nil {
		t.Fatal(err)
	}
	for link, target := range map[string]string{
		"inside": "src", "outside": outside, "absolute": filepath.Join(dir, "src"), "notes": ".gitignore",
		"leak": filepath.Join(outside, "secret"),
	} {
		if err := os.Symlink(target, filepath.Join(dir, link)); err != nil {
			t.Fatal(err)
		}
	}
	st := openStore(t)
	if err := st.AddWorkspace(&store.Workspace{ID: "w", Path: dir, CreatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	if err := st.AddSession("w", &store.Session{ID: "s", Harness: "fake", Directory: dir, CreatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	s, err := newServer(st, &config.Config{}, 0, nil, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := connect(t, s)

	list := func(path string) ([]string, map[string]bool) {
		t.Helper()
		var result struct {
			Entries []folderEntry `json:"entries"`
		}
		raw := c.call("session/list_folder", map[string]string{"session_id": "s", "path": path})
		if err := json.Unmarshal(raw, &result); err != nil || result.Entries == nil {
			t.Fatalf("listing %q returned %s", path, raw)
		}
		var names []string
		folders := map[string]bool{}
		for _, e := range result.Entries {
			names = append(names, e.Name)
			folders[e.Name] = e.Folder
		}
		return names, folders
	}
	_, got := list("")
	want := map[string]bool{
		"src": true, "empty": true, "inside": true, "outside": false, "absolute": false, "notes": false,
		".gitignore": false, "bin.dat": false, "big.txt": false, "latin1.txt": false, "pipe": false, "leak": false,
	}
	if !maps.Equal(got, want) {
		t.Errorf("root listed %v, want %v", got, want)
	}
	if _, got := list("src"); !maps.Equal(got, map[string]bool{"main.go": false, "nested": true}) {
		t.Errorf("src listed %v", got)
	}
	if names, _ := list("empty"); len(names) != 0 {
		t.Errorf("empty folder listed %v", names)
	}

	refused := func(method string, params map[string]string, code int, message string) {
		t.Helper()
		response := c.request(method, params)
		if response.Error == nil || response.Error.Code != code || !strings.Contains(response.Error.Message, message) {
			t.Errorf("%s %v: %.200s %+v, want error %d %q", method, params, response.Result, response.Error, code, message)
		}
	}
	in := func(path string) map[string]string { return map[string]string{"session_id": "s", "path": path} }
	refused("session/list_folder", in("../x"), -32602, "path must be relative to the directory")
	refused("session/list_folder", in(outside), -32602, "path must be relative to the directory")
	refused("session/list_folder", in("outside"), -32000, "")
	refused("session/list_folder", in(".gitignore"), -32000, "")
	for _, method := range []string{"session/list_folder", "session/read_file"} {
		refused(method, map[string]string{"path": "notes"}, -32602, "session_id is required")
		refused(method, map[string]string{"session_id": "missing", "path": "notes"}, -32001, "session not found")
	}

	read := func(path string) string {
		t.Helper()
		var result struct {
			Text *string `json:"text"`
		}
		raw := c.call("session/read_file", in(path))
		if err := json.Unmarshal(raw, &result); err != nil || result.Text == nil {
			t.Fatalf("reading %q returned %s", path, raw)
		}
		return *result.Text
	}
	if got := read("src/main.go"); got != "package main\n" {
		t.Errorf("src/main.go read %q", got)
	}
	if got := read("notes"); got != "ignored.log\n" {
		t.Errorf("notes read %q", got)
	}
	refused("session/read_file", in("bin.dat"), -32000, "file is binary")
	refused("session/read_file", in("big.txt"), -32000, "file is larger than 1 MiB")
	refused("session/read_file", in("latin1.txt"), -32000, "file is not UTF-8 text")
	refused("session/read_file", in("src"), -32000, "not a regular file")
	refused("session/read_file", in("pipe"), -32000, "not a regular file")
	refused("session/read_file", in("leak"), -32000, "")
	refused("session/read_file", in("missing.txt"), -32000, "no such file or directory")
	refused("session/read_file", in(""), -32602, "path must be relative to the directory")
	refused("session/read_file", in("../x"), -32602, "path must be relative to the directory")
	refused("session/read_file", in(filepath.Join(outside, "secret")), -32602, "path must be relative to the directory")
}
