package store

import (
	"database/sql"
	"os"
	"path/filepath"
	"reflect"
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
	st := openWorkspace(t, path)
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
	st := openWorkspace(t, filepath.Join(t.TempDir(), "ox.db"))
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
}

// A database with the creators table of a store that recorded who started a
// session opens, without the table.
func TestOpenDropsCreators(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ox.db")
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec(`CREATE TABLE creators (
	session_id TEXT PRIMARY KEY REFERENCES sessions ON DELETE CASCADE,
	creator_id TEXT NOT NULL REFERENCES sessions ON DELETE CASCADE
)`); err != nil {
		t.Fatal(err)
	}
	st.Close()
	if st, err = Open(path); err != nil {
		t.Fatalf("a database with a creators table did not open: %v", err)
	}
	defer st.Close()
	var n int
	if err := st.db.QueryRow(`SELECT count(*) FROM sqlite_master WHERE name = 'creators'`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("the creators table remains: %d, %v", n, err)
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

// A session's image reads back.
func TestImages(t *testing.T) {
	st := openWorkspace(t, filepath.Join(t.TempDir(), "ox.db"))
	if err := st.AddSession("w", &Session{ID: "s", Directory: "/w", CreatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	if err := st.AddImages("s", []Image{{ID: "i", MimeType: "image/png", Data: []byte("png")}}); err != nil {
		t.Fatal(err)
	}
	if image, err := st.Image("s", "i"); err != nil || image == nil || string(image.Data) != "png" {
		t.Fatalf("the stored image read %+v, %v", image, err)
	}
}

// A session moves from the directory it launched in, which stays fixed, and
// its directory reads back through a reopen.
func TestDirectories(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ox.db")
	st := openWorkspace(t, path)
	if err := st.AddSession("w", &Session{ID: "s", Directory: "/w", CreatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetDirectory("s", "relative"); err == nil {
		t.Fatal("a relative directory was stored")
	}
	if err := st.SetDirectory("s", "/elsewhere"); err != nil {
		t.Fatal(err)
	}
	st.Close()
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	workspaces, err := st.Workspaces()
	if err != nil {
		t.Fatal(err)
	}
	if got := workspaces[0].Sessions[0]; got.LaunchDirectory != "/w" || got.Directory != "/elsewhere" {
		t.Fatalf("the session reads back launched in %q, working in %q", got.LaunchDirectory, got.Directory)
	}
}

// A database whose sessions predate moving directories opens with each
// session launched where it works, without the worktree tables.
func TestOpenAddsLaunchDirectory(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ox.db")
	st := openWorkspace(t, path)
	if err := st.AddSession("w", &Session{ID: "s", Directory: "/w/sub", CreatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec(`ALTER TABLE sessions DROP COLUMN launch_directory;
		CREATE TABLE worktrees (session_id TEXT PRIMARY KEY, worktree TEXT NOT NULL);
		CREATE TABLE worktree_branches (session_id TEXT PRIMARY KEY, branch TEXT NOT NULL)`); err != nil {
		t.Fatal(err)
	}
	st.Close()
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	workspaces, err := st.Workspaces()
	if err != nil {
		t.Fatal(err)
	}
	if got := workspaces[0].Sessions[0]; got.LaunchDirectory != "/w/sub" || got.Directory != "/w/sub" {
		t.Fatalf("the session reads back launched in %q, working in %q", got.LaunchDirectory, got.Directory)
	}
	var n int
	if err := st.db.QueryRow(`SELECT count(*) FROM sqlite_master WHERE name IN ('worktrees', 'worktree_branches')`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("the worktree tables remain: %d, %v", n, err)
	}
}

// Every field of a session reads back as it was stored and set.
func TestSessionsReadBack(t *testing.T) {
	st := openWorkspace(t, filepath.Join(t.TempDir(), "ox.db"))
	created := time.Date(2026, 1, 2, 3, 4, 5, 6, time.UTC)
	full := &Session{ID: "full", Harness: "claude", Model: "opus", Effort: "high", PermissionMode: "plan", ResumeToken: "token",
		Directory: "/t/x/sub", Title: "Title", CreatedAt: created}
	child := &Session{ID: "child", Directory: "/w", CreatedAt: created.Add(time.Second),
		Child: &Child{ParentID: "full", Name: "worker", Title: "Worker"}}
	titled := &Session{ID: "titled", Directory: "/w", CreatedAt: created.Add(2 * time.Second)}
	bare := &Session{ID: "bare", Directory: "/w", CreatedAt: created.Add(3 * time.Second)}
	for _, s := range []*Session{full, child, titled, bare} {
		if err := st.AddSession("w", s); err != nil {
			t.Fatal(err)
		}
	}
	at := created
	add := func(data string, marksUnread bool) int64 {
		t.Helper()
		at = at.Add(time.Second)
		position, err := st.AddEvent("full", Event{CreatedAt: at, Data: []byte(data), MarksUnread: marksUnread})
		if err != nil {
			t.Fatal(err)
		}
		return position
	}
	add(`{"type":"prompt","text":"first"}`, false)
	add(`{"type":"prompt","images":["image"]}`, false)
	latest := at
	add(`{"type":"prompt","from":"parent"}`, false)
	add(`{"type":"prompt","reports":[{"from":"child"}]}`, false)
	add(`{"type":"prompt","shell_completion":{}}`, false)
	finished := add(`{"type":"result"}`, true)
	read := add(`{"type":"parked"}`, false)
	for _, err := range []error{
		st.SetArchived([]string{"full"}, true),
		st.SetTitle("titled", "Generated"),
		st.SetPinned("titled", true),
		st.SetRead("full", read),
	} {
		if err != nil {
			t.Fatal(err)
		}
	}
	workspaces, err := st.Workspaces()
	if err != nil {
		t.Fatal(err)
	}
	wantFull := *full
	wantFull.LastUserMessageAt = latest
	wantFull.Archived, wantFull.Read, wantFull.Finished = true, read, finished
	wantTitled := *titled
	wantTitled.Title, wantTitled.Pinned = "Generated", true
	want := []*Session{&wantFull, child, &wantTitled, bare}
	if got := workspaces[0].Sessions; !reflect.DeepEqual(got, want) {
		t.Fatalf("Workspaces read %+v, want %+v", got, want)
	}
}

// Deleting a session deletes every row that belongs to it.
func TestDeleteSessionDeletesItsRows(t *testing.T) {
	st := openWorkspace(t, filepath.Join(t.TempDir(), "ox.db"))
	for _, s := range []*Session{
		{ID: "parent", Directory: "/t/x", CreatedAt: time.Now()},
		{ID: "child", Directory: "/w", CreatedAt: time.Now(), Child: &Child{ParentID: "parent", Name: "worker", Title: "Worker"}},
	} {
		if err := st.AddSession("w", s); err != nil {
			t.Fatal(err)
		}
	}
	position, err := st.AddEvent("parent", Event{CreatedAt: time.Now(), Data: []byte(`{"type":"result"}`)})
	if err != nil {
		t.Fatal(err)
	}
	for _, err := range []error{
		st.SetRead("parent", position),
		st.SetTitle("parent", "Title"),
		st.SetArchived([]string{"parent"}, true),
		st.SetPinned("parent", true),
		st.SetPaused("parent", true),
		st.AddImages("parent", []Image{{ID: "i", MimeType: "image/png", Data: []byte("png")}}),
	} {
		if err != nil {
			t.Fatal(err)
		}
	}
	tables := []string{"sessions", "events", "reads", "children", "archived", "pinned", "paused", "titles", "images"}
	rows := func(table string) int {
		t.Helper()
		var n int
		if err := st.db.QueryRow(`SELECT count(*) FROM ` + table).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	for _, table := range tables {
		if rows(table) == 0 {
			t.Fatalf("%s has no row to delete", table)
		}
	}
	for _, id := range []string{"child", "parent"} {
		if err := st.DeleteSession(id); err != nil {
			t.Fatal(err)
		}
	}
	for _, table := range tables {
		if n := rows(table); n != 0 {
			t.Errorf("%d %s rows outlived their session", n, table)
		}
	}
}

// A pin survives a reopen, and an unpin removes it.
func TestPinned(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ox.db")
	st := openWorkspace(t, path)
	for _, id := range []string{"pinned", "other"} {
		if err := st.AddSession("w", &Session{ID: id, Directory: "/w", CreatedAt: time.Now()}); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.SetPaused("other", true); err != nil {
		t.Fatal(err)
	}
	if err := st.SetPinned("pinned", true); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	workspaces, err := st.Workspaces()
	if err != nil {
		t.Fatal(err)
	}
	pinned, other := workspaces[0].Sessions[0], workspaces[0].Sessions[1]
	if pinned.Paused || !other.Paused {
		t.Errorf("paused after reopening: pinned %v, other %v", pinned.Paused, other.Paused)
	}
	if !pinned.Pinned || other.Pinned {
		t.Errorf("pinned: pinned %v, other %v", pinned.Pinned, other.Pinned)
	}
	if err := st.SetPinned("pinned", false); err != nil {
		t.Fatal(err)
	}
	if workspaces, err = st.Workspaces(); err != nil || workspaces[0].Sessions[0].Pinned {
		t.Errorf("unpinned session listed pinned: %v", err)
	}
}

// Events have positions that grow, a session's read position only moves
// forward, and its finished position comes from events that mark it unread. A
// database from before read positions starts each session read through its
// latest event.
func TestReads(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ox.db")
	st := openWorkspace(t, path)
	for _, id := range []string{"a", "b"} {
		if err := st.AddSession("w", &Session{ID: id, Directory: "/w", CreatedAt: time.Now()}); err != nil {
			t.Fatal(err)
		}
	}
	add := func(id, data string, marksUnread bool) int64 {
		t.Helper()
		position, err := st.AddEvent(id, Event{CreatedAt: time.Now(), Data: []byte(data), MarksUnread: marksUnread})
		if err != nil {
			t.Fatal(err)
		}
		return position
	}
	sessions := func(st *Store) map[string]*Session {
		t.Helper()
		workspaces, err := st.Workspaces()
		if err != nil {
			t.Fatal(err)
		}
		byID := map[string]*Session{}
		for _, s := range workspaces[0].Sessions {
			byID[s.ID] = s
		}
		return byID
	}

	t.Log("positions grow, and only events that mark unread advance Finished")
	prompt := add("a", `{"type":"prompt"}`, false)
	result := add("a", `{"type":"result"}`, true)
	parentResult := add("a", `{"type":"result"}`, false)
	add("a", `{"type":"result","result":{"quiet":true}}`, false)
	add("b", `{"type":"text_delta"}`, false)
	exited := add("b", `{"type":"exited"}`, true)
	trailing := add("a", `{"type":"parked"}`, false)
	if prompt >= result || result >= exited || exited >= trailing {
		t.Fatalf("positions %d, %d, %d, %d do not grow", prompt, result, exited, trailing)
	}
	if got := sessions(st); got["a"].Finished != result || got["b"].Finished != exited || got["a"].Read != 0 {
		t.Fatalf("a finished %d read %d, b finished %d; want %d, 0, %d", got["a"].Finished, got["a"].Read, got["b"].Finished, result, exited)
	}

	t.Log("the read position only moves forward")
	for _, step := range []struct{ set, want int64 }{{result, result}, {prompt, result}, {trailing, trailing}} {
		if err := st.SetRead("a", step.set); err != nil {
			t.Fatal(err)
		}
		if got := sessions(st)["a"].Read; got != step.want {
			t.Fatalf("after SetRead(%d) the read position is %d, want %d", step.set, got, step.want)
		}
	}

	reopen := func(legacySchema string) {
		t.Helper()
		if err := st.Close(); err != nil {
			t.Fatal(err)
		}
		if legacySchema != "" {
			raw, err := sql.Open("sqlite", "file:"+path)
			if err != nil {
				t.Fatal(err)
			}
			_, err = raw.Exec(legacySchema)
			raw.Close()
			if err != nil {
				t.Fatal(err)
			}
		}
		next, err := Open(path)
		if err != nil {
			t.Fatal(err)
		}
		st = next
		t.Cleanup(func() { next.Close() })
	}

	t.Log("reopening retains both read positions and the recorded unread decisions")
	reopen("")
	if got := sessions(st); got["a"].Read != trailing || got["b"].Read != 0 || got["a"].Finished != result || got["b"].Finished != exited {
		t.Fatalf("reopened positions: a read %d finished %d, b read %d finished %d; want %d, %d, 0, %d", got["a"].Read, got["a"].Finished, got["b"].Read, got["b"].Finished, trailing, result, exited)
	}

	t.Log("a database with read positions but without unread decisions keeps its previous positions")
	reopen(`ALTER TABLE events DROP COLUMN marks_unread`)
	if got := sessions(st); got["a"].Read != trailing || got["b"].Read != 0 || got["a"].Finished != parentResult || got["b"].Finished != exited {
		t.Fatalf("migrated positions: a read %d finished %d, b read %d finished %d; want %d, %d, 0, %d", got["a"].Read, got["a"].Finished, got["b"].Read, got["b"].Finished, trailing, parentResult, exited)
	}

	t.Log("a database without read positions starts each session read through its latest event")
	reopen(`DROP TABLE reads; ALTER TABLE events DROP COLUMN marks_unread`)
	if got := sessions(st); got["a"].Read != trailing || got["b"].Read != exited {
		t.Fatalf("seeded read positions are a %d, b %d; want %d, %d", got["a"].Read, got["b"].Read, trailing, exited)
	}
	if got := sessions(st); got["a"].Finished != parentResult || got["b"].Finished != exited {
		t.Fatalf("migrated finished positions are a %d, b %d; want %d, %d", got["a"].Finished, got["b"].Finished, parentResult, exited)
	}
}

// openWorkspace opens the store at path, holding workspace w at /w, until the
// test ends.
func openWorkspace(t *testing.T, path string) *Store {
	t.Helper()
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	if err := st.AddWorkspace(&Workspace{ID: "w", Path: "/w", CreatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	return st
}
