package store

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestOpenUsesLiteralPath(t *testing.T) {
	dir := t.TempDir()
	t.Run("absolute", func(t *testing.T) { testLiteralPath(t, filepath.Join(dir, "ox?literal%3f#name.db")) })
	t.Run("relative", func(t *testing.T) {
		t.Chdir(dir)
		testLiteralPath(t, ":memory:")
	})
}

func testLiteralPath(t *testing.T, path string) {
	t.Helper()
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.AddWorkspace(&Workspace{ID: "w", Path: t.TempDir(), CreatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("SQLite did not open the literal database path: %v", err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	other, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	if workspaces, err := other.Workspaces(); err != nil || len(workspaces) != 1 || workspaces[0].ID != "w" {
		t.Fatalf("reopening the database lost its workspace: %+v, %v", workspaces, err)
	}
}

// A child's row is stored with its session and goes with it; its name is
// unique among its parent's children, and its parent cannot be deleted first.
// Every session stores an absolute directory.
func TestChildren(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ox.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.AddWorkspace(&Workspace{ID: "w", Path: "/w", CreatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	add := func(id, name string) error {
		r := &Session{ID: id, Directory: "/w", CreatedAt: time.Now()}
		if name != "" {
			r.Child = &Child{ParentID: "parent", Name: name, Title: "Title " + name}
			r.Directory = "/d/" + name
		}
		return st.AddSession("w", r)
	}
	for _, directory := range []string{"", "relative"} {
		if err := st.AddSession("w", &Session{ID: "unrooted", Directory: directory, CreatedAt: time.Now()}); err == nil {
			t.Fatalf("a session with directory %q was stored", directory)
		}
	}
	if err := add("parent", ""); err != nil {
		t.Fatal(err)
	}
	if err := add("first", "worker"); err != nil {
		t.Fatal(err)
	}
	if err := add("second", "worker"); err == nil {
		t.Fatal("a second child named worker was stored")
	}
	workspaces, err := st.Workspaces()
	if err != nil {
		t.Fatal(err)
	}
	if sessions := workspaces[0].Sessions; len(sessions) != 2 || sessions[0].Child != nil || sessions[0].Directory != "/w" ||
		*sessions[1].Child != (Child{ParentID: "parent", Name: "worker", Title: "Title worker"}) || sessions[1].Directory != "/d/worker" {
		t.Fatalf("Workspaces read %+v", sessions)
	}
	if err := st.DeleteSession("parent"); err == nil {
		t.Fatal("a parent with a child was deleted")
	}
	if err := st.DeleteSession("first"); err != nil {
		t.Fatal(err)
	}
	if err := add("second", "worker"); err != nil {
		t.Fatalf("a deleted child's name stayed taken: %v", err)
	}

	if err := st.AddSession("w", &Session{ID: "both", Directory: "/w", CreatedAt: time.Now(),
		Child: &Child{ParentID: "parent", Name: "both", Title: "Both"}, Creator: "parent"}); err == nil {
		t.Fatal("a child with a creator was stored")
	}
	if err := add("creator", ""); err != nil {
		t.Fatal(err)
	}
	if err := st.AddSession("w", &Session{ID: "started", Directory: "/w", CreatedAt: time.Now(), Creator: "creator", Title: "Started"}); err != nil {
		t.Fatal(err)
	}
	started := func() *Session {
		t.Helper()
		workspaces, err := st.Workspaces()
		if err != nil {
			t.Fatal(err)
		}
		for _, r := range workspaces[0].Sessions {
			if r.ID == "started" {
				return r
			}
		}
		t.Fatal("the started session was not read")
		return nil
	}
	if r := started(); r.Creator != "creator" || r.Title != "Started" || r.Child != nil {
		t.Fatalf("Workspaces read the started session %+v", r)
	}
	if err := st.DeleteSession("creator"); err != nil {
		t.Fatalf("a creator with a started session was not deleted: %v", err)
	}
	if r := started(); r.Creator != "" || r.Title != "Started" {
		t.Fatalf("after its creator was deleted Workspaces read the started session %+v", r)
	}
}

func TestStoreHoldsDatabaseUntilClose(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ox.db")
	first, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if second, err := Open(path); err == nil || !strings.Contains(err.Error(), "another oxd is using") {
		if second != nil {
			second.Close()
		}
		t.Fatalf("a second store opened a held database: %v", err)
	}
	if err := first.Close(); err != nil {
		t.Fatal(err)
	}
	again, err := Open(path)
	if err != nil {
		t.Fatalf("a closed store still holds its database: %v", err)
	}
	again.Close()
}

// A session's images go with it.
func TestImagesDeletedWithSession(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ox.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.AddWorkspace(&Workspace{ID: "w", Path: "/w", CreatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	if err := st.AddSession("w", &Session{ID: "s", Directory: "/w", CreatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	if err := st.AddImages("s", []Image{{ID: "i", MimeType: "image/png", Data: []byte("png")}}); err != nil {
		t.Fatal(err)
	}
	if image, err := st.Image("s", "i"); err != nil || image == nil || string(image.Data) != "png" {
		t.Fatalf("the stored image read %+v, %v", image, err)
	}
	if err := st.DeleteSession("s"); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := st.db.QueryRow(`SELECT count(*) FROM images`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("%d images outlived their session: %v", left, err)
	}
}

// A session's worktree is read with it and goes with it; a child cannot have
// one.
func TestWorktrees(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ox.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.AddWorkspace(&Workspace{ID: "w", Path: "/w", CreatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	if err := st.AddSession("w", &Session{ID: "owner", Directory: "/t/x/sub", Worktree: "/t/x", CreatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	if err := st.AddSession("w", &Session{ID: "plain", Directory: "/w", CreatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	child := &Session{ID: "child", Directory: "/t/x/sub", Worktree: "/t/x", CreatedAt: time.Now(),
		Child: &Child{ParentID: "owner", Name: "worker", Title: "Worker"}}
	if err := st.AddSession("w", child); err == nil {
		t.Fatal("a child with a worktree was stored")
	}
	workspaces, err := st.Workspaces()
	if err != nil {
		t.Fatal(err)
	}
	if sessions := workspaces[0].Sessions; len(sessions) != 2 || sessions[0].Worktree != "/t/x" || sessions[1].Worktree != "" {
		t.Fatalf("Workspaces read %+v, %+v", sessions[0], sessions[len(sessions)-1])
	}
	if err := st.DeleteSession("owner"); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := st.db.QueryRow(`SELECT count(*) FROM worktrees`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("%d worktrees outlived their session: %v", left, err)
	}
}

// A session's generated title is read with it and goes with it.
func TestTitles(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ox.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.AddWorkspace(&Workspace{ID: "w", Path: "/w", CreatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"titled", "untitled"} {
		if err := st.AddSession("w", &Session{ID: id, Directory: "/w", CreatedAt: time.Now()}); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.SetTitle("titled", "A title"); err != nil {
		t.Fatal(err)
	}
	workspaces, err := st.Workspaces()
	if err != nil {
		t.Fatal(err)
	}
	if sessions := workspaces[0].Sessions; len(sessions) != 2 || sessions[0].Title != "A title" || sessions[1].Title != "" {
		t.Fatalf("Workspaces read %+v", sessions)
	}
	if err := st.DeleteSession("titled"); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := st.db.QueryRow(`SELECT count(*) FROM titles`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("%d titles outlived their session: %v", left, err)
	}
}

// A pin survives a reopen and goes with its session's unpin. A session's
// ActiveAt is its last event other than parked, or its creation without one.
func TestPinnedAndActiveAt(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ox.db")
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { st.Close() }()
	created := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	if err := st.AddWorkspace(&Workspace{ID: "w", Path: "/w", CreatedAt: created}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"used", "unused"} {
		if err := st.AddSession("w", &Session{ID: id, Directory: "/w", CreatedAt: created}); err != nil {
			t.Fatal(err)
		}
	}
	prompted := created.Add(time.Minute)
	for _, e := range []Event{
		{created.Add(time.Second), []byte(`{"type":"state","state":"working"}`)},
		{prompted, []byte(`{"type":"prompt","text":"hi"}`)},
		{created.Add(time.Hour), []byte(`{"type":"parked"}`)},
	} {
		if err := st.AddEvent("used", e); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.AddEvent("unused", Event{created.Add(time.Hour), []byte(`{"type":"parked"}`)}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetPinned("used", true); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	if st, err = Open(path); err != nil {
		t.Fatal(err)
	}
	workspaces, err := st.Workspaces()
	if err != nil {
		t.Fatal(err)
	}
	used, unused := workspaces[0].Sessions[0], workspaces[0].Sessions[1]
	if !used.Pinned || unused.Pinned {
		t.Errorf("pinned: used %v, unused %v", used.Pinned, unused.Pinned)
	}
	if !used.ActiveAt.Equal(prompted) {
		t.Errorf("used ActiveAt = %v, want %v", used.ActiveAt, prompted)
	}
	if !unused.ActiveAt.Equal(created) {
		t.Errorf("unused ActiveAt = %v, want %v", unused.ActiveAt, created)
	}
	if err := st.SetPinned("used", false); err != nil {
		t.Fatal(err)
	}
	if workspaces, err = st.Workspaces(); err != nil || workspaces[0].Sessions[0].Pinned {
		t.Errorf("unpinned session listed pinned: %v", err)
	}
}
