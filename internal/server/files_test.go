package server

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/kkestell/ox/internal/config"
	"github.com/kkestell/ox/internal/store"
)

func TestWorkspaceFilesWithoutSession(t *testing.T) {
	c := connect(t, fakeServer(t, openStore(t), 0))
	dir := gitRepo(t)
	writeFiles(t, dir, map[string]string{"sub/example": "hello"})
	id := addWorkspace(t, c, dir)
	params := map[string]string{"workspace_id": id}
	if got := c.call("workspace/list_changes", params); !strings.Contains(string(got), `"path":"sub/example"`) {
		t.Errorf("changes: %s", got)
	}
	params["path"] = "sub"
	if got := c.call("workspace/list_folder", params); !strings.Contains(string(got), `"name":"example"`) {
		t.Errorf("folder: %s", got)
	}
	params["path"] = "sub/example"
	if got := c.call("workspace/read_file", params); string(got) != `{"text":"hello"}` {
		t.Errorf("file: %s", got)
	}
	for _, path := range []string{"../example", filepath.Join(dir, "sub/example")} {
		params["path"] = path
		if c.request("workspace/read_file", params).Error == nil {
			t.Errorf("accepted %q", path)
		}
	}
}

// Listing stays in the session's directory. Reads may use an absolute path
// in another checkout, but neither operation follows symlinks out of its root.
func TestSessionFiles(t *testing.T) {
	dir, outside, archived := gitRepo(t), t.TempDir(), t.TempDir()
	checkout := t.TempDir()
	for _, folder := range []string{"src", "src/nested", "empty"} {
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
	images := map[string]struct{ mime, encoded string }{
		"png.txt":    {"image/png", "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABAQMAAAAl21bKAAAAA1BMVEX/AAAZ4gk3AAAACklEQVQI12NgAAAAAgAB4iG8MwAAAABJRU5ErkJggg=="},
		"pixel.jpg":  {"image/jpeg", "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAABAAEDAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAVAQEBAAAAAAAAAAAAAAAAAAAHCf/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/ADoDFU3/2Q=="},
		"pixel.gif":  {"image/gif", "R0lGODlhAQABAPAAAP8AAAAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw=="},
		"pixel.webp": {"image/webp", "UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoBAAEAAgA0JaACdLoB+AADsAD+8MQL/yC5YXXI1/8gP+QH/ID/+PIAAAA="},
	}
	for name, image := range images {
		data, err := base64.StdEncoding.DecodeString(image.encoded)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, name), data, 0o644); err != nil {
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
	for path, content := range map[string]string{
		filepath.Join(checkout, "notes.md"): "checkout notes\n",
		filepath.Join(checkout, "big.txt"):  files["big.txt"],
		filepath.Join(archived, "notes.md"): "archived notes\n",
	} {
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(filepath.Join(dir, "src", "main.go"), filepath.Join(checkout, "leak")); err != nil {
		t.Fatal(err)
	}
	st := openStore(t)
	storeParked(t, st, dir,
		&store.Session{ID: "s", Harness: "fake"},
		&store.Session{ID: "w", Harness: "fake", Directory: checkout, Child: &store.Child{ParentID: "s", Name: "worker", Title: "Worker"}},
		&store.Session{ID: "x", Harness: "fake", Directory: archived},
	)
	storeParked(t, st, outside, &store.Session{ID: "o", Harness: "fake"})
	if err := st.SetArchived([]string{"x"}, true); err != nil {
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
		"src": true, "sub": true, "empty": true, "inside": true, "outside": false, "absolute": false, "notes": false,
		".gitignore": false, "bin.dat": false, "big.txt": false, "latin1.txt": false, "pipe": false, "leak": false,
	}
	for name := range images {
		want[name] = false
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

	readContent := func(path, field string) json.RawMessage {
		t.Helper()
		var result map[string]json.RawMessage
		raw := c.call("session/read_file", in(path))
		if err := json.Unmarshal(raw, &result); err != nil || len(result) != 1 || result[field] == nil {
			t.Fatalf("reading %q returned %s, want only %q", path, raw, field)
		}
		return result[field]
	}
	read := func(path string) string {
		t.Helper()
		raw := readContent(path, "text")
		var text *string
		if err := json.Unmarshal(raw, &text); err != nil || text == nil {
			t.Fatalf("reading %q returned %s", path, raw)
		}
		return *text
	}
	for _, path := range []string{"src/main.go", filepath.Join(dir, "src", "main.go")} {
		if got := read(path); got != "package main\n" {
			t.Errorf("%s read %q", path, got)
		}
	}
	if got := read(filepath.Join(checkout, "notes.md")); got != "checkout notes\n" {
		t.Errorf("checkout notes read %q", got)
	}
	if got := read("notes"); got != "ignored.log\n" {
		t.Errorf("notes read %q", got)
	}
	if got := read(".DS_Store"); got != "" {
		t.Errorf("empty file read %q", got)
	}
	for name, image := range images {
		var result struct {
			MimeType string `json:"mime_type"`
			Data     []byte `json:"data"`
		}
		raw := readContent(name, "image")
		data, _ := base64.StdEncoding.DecodeString(image.encoded)
		if err := json.Unmarshal(raw, &result); err != nil || result.MimeType != image.mime || !bytes.Equal(result.Data, data) {
			t.Errorf("reading %q returned %s", name, raw)
		}
	}
	refused("session/read_file", in("bin.dat"), -32000, "file is binary")
	refused("session/read_file", in("big.txt"), -32000, "file is larger than 1 MiB")
	refused("session/read_file", in("latin1.txt"), -32000, "file is not UTF-8 text")
	refused("session/read_file", in("src"), -32000, "not a regular file")
	refused("session/read_file", in("pipe"), -32000, "not a regular file")
	refused("session/read_file", in("leak"), -32000, "")
	refused("session/read_file", in("missing.txt"), -32000, "no such file or directory")
	refused("session/read_file", in(filepath.Join(checkout, "big.txt")), -32000, "file is larger than 1 MiB")
	refused("session/read_file", in(filepath.Join(checkout, "leak")), -32000, "")
	for _, path := range []string{"", "../x", checkout + "/../" + filepath.Base(checkout) + "/notes.md"} {
		refused("session/read_file", in(path), -32602, "path must be relative to the directory or a clean absolute path")
	}
	for _, path := range []string{filepath.Join(outside, "secret"), filepath.Join(archived, "notes.md")} {
		refused("session/read_file", in(path), -32602, "path is outside the workspace's checkouts")
	}
}
