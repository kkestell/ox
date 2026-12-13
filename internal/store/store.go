package store

import (
	"database/sql"
	"errors"
	"fmt"
	"iter"
	"net/url"
	"os"
	"path/filepath"
	"syscall"
	"time"

	"github.com/kkestell/ox/internal/agent"
	_ "modernc.org/sqlite"
)

type Workspace struct {
	ID        string
	Path      string
	Name      string
	CreatedAt time.Time
	Sessions  []*Session
}

// Session is a conversation with a harness.
type Session struct {
	ID             string
	Harness        string
	Model          string
	Effort         string
	PermissionMode agent.PermissionMode
	// ResumeToken is the harness's token for resuming the conversation,
	// empty until the harness has saved enough to resume it.
	ResumeToken string
	// Directory is the absolute directory the harness runs in, fixed at
	// creation.
	Directory string
	CreatedAt time.Time
	// Child is set for a child session, nil for a top-level one.
	Child    *Child
	Archived bool
	// Pinned is set for a top-level session the user pinned.
	Pinned bool
	Paused bool
	// Title is a top-level session's title: the one the session that started
	// it gave it, or else its generated title, empty until it has one.
	Title string
	// Worktree is the root of the git worktree a top-level session was
	// created in, empty for a session without one. Fixed at creation.
	Worktree string
	// WorktreeBranch is the branch the worktree was on when an archive last
	// removed its folder, empty before one has.
	WorktreeBranch string
	// Read is the history position through which the user has read the
	// session, 0 before any.
	Read int64
	// Finished is the history position of the latest turn end that marked the
	// session unread, 0 before any.
	Finished int64
	// LastUserMessageAt is when the harness took the latest direct user prompt.
	LastUserMessageAt time.Time
}

// Child is what makes a session a child: its parent, its name among the
// parent's children, and its title.
type Child struct {
	ParentID string `json:"parent_id"`
	Name     string `json:"name"`
	Title    string `json:"title"`
}

// Image is an image attached to a prompt or returned by a tool call.
type Image struct {
	ID       string
	MimeType string
	Data     []byte
}

// Event is one recorded session update, as JSON.
type Event struct {
	CreatedAt   time.Time
	Data        []byte
	MarksUnread bool
}

// Store holds its database exclusively, through a lock on a file beside it,
// from Open until Close.
type Store struct {
	db   *sql.DB
	lock *os.File
}

func Open(path string) (*Store, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	// SQLite's own locks on the database file are POSIX locks, which a flock
	// on the same file conflicts with on macOS, so the lock has its own file.
	// The kernel releases it when the process exits.
	lock, err := os.OpenFile(path+".lock", os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		lock.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) {
			return nil, fmt.Errorf("another oxd is using %s", path)
		}
		return nil, err
	}
	// SQLite's file URI decodes the path, rather than treating its punctuation
	// as the start of the DSN's options. ./ keeps special names like :memory:
	// from being interpreted as anything other than relative filenames.
	uri := "file:"
	if filepath.IsAbs(path) {
		uri += "//" // empty authority, then the absolute path
	} else {
		uri += "./"
	}
	dsn := uri + (&url.URL{Path: path}).EscapedPath() + "?_pragma=foreign_keys(1)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)"
	// In WAL mode, synchronous(NORMAL) keeps every commit through a killed
	// process without waiting on fsync; only a power loss drops the latest.
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		lock.Close()
		return nil, err
	}
	// Serialize this store's operations on one SQLite connection.
	db.SetMaxOpenConns(1)
	if err := migrate(db); err != nil {
		db.Close()
		lock.Close()
		return nil, err
	}
	return &Store{db, lock}, nil
}

// withTx runs f in a transaction that commits only when f returns nil.
func withTx(db *sql.DB, f func(*sql.Tx) error) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := f(tx); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) Close() error {
	err := s.db.Close()
	s.lock.Close()
	return err
}

func (s *Store) Workspaces() ([]*Workspace, error) {
	workspaces, err := s.loadWorkspaces()
	if err != nil {
		return nil, err
	}
	byID := map[string]*Workspace{}
	for _, w := range workspaces {
		byID[w.ID] = w
	}

	rows, err := s.db.Query(sessionsQuery)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		workspaceID, r, err := scanSession(rows)
		if err != nil {
			return nil, err
		}
		w := byID[workspaceID]
		w.Sessions = append(w.Sessions, r)
	}
	return workspaces, rows.Err()
}

const directPrompt = `json_extract(data, '$.type') = 'prompt' AND json_extract(data, '$.from') IS NULL
	AND json_extract(data, '$.reports') IS NULL AND json_extract(data, '$.shell_completion') IS NULL`

// sessionsQuery selects each session with its facts from the side tables, in
// creation order, in the columns scanSession reads.
const sessionsQuery = `SELECT s.workspace_id, s.id, s.harness, s.model, s.effort, s.permission_mode, s.resume_token, s.created_at, s.directory,
		c.parent_id, c.name, c.title, a.session_id IS NOT NULL, coalesce(t.title, ''), coalesce(wt.worktree, ''),
		p.session_id IS NOT NULL, pause.session_id IS NOT NULL, coalesce(wb.branch, ''), coalesce(rd.position, 0),
		coalesce((SELECT max(id) FROM events e WHERE e.session_id = s.id
			AND e.marks_unread), 0),
		(SELECT created_at FROM events WHERE session_id = s.id AND ` + directPrompt + ` ORDER BY id DESC LIMIT 1)
	FROM sessions s LEFT JOIN children c ON c.session_id = s.id
		LEFT JOIN archived a ON a.session_id = s.id LEFT JOIN pinned p ON p.session_id = s.id LEFT JOIN titles t ON t.session_id = s.id LEFT JOIN worktrees wt ON wt.session_id = s.id
		LEFT JOIN paused pause ON pause.session_id = s.id
		LEFT JOIN worktree_branches wb ON wb.session_id = s.id LEFT JOIN reads rd ON rd.session_id = s.id
	ORDER BY s.created_at, s.rowid`

// scanSession decodes a row of sessionsQuery into its workspace's ID and its
// session.
func scanSession(rows *sql.Rows) (workspaceID string, r *Session, err error) {
	r = &Session{}
	var created string
	var parentID, name, title, lastUserMessageAt sql.NullString
	if err := rows.Scan(&workspaceID, &r.ID, &r.Harness, &r.Model, &r.Effort, &r.PermissionMode, &r.ResumeToken, &created, &r.Directory,
		&parentID, &name, &title, &r.Archived, &r.Title, &r.Worktree,
		&r.Pinned, &r.Paused, &r.WorktreeBranch, &r.Read, &r.Finished, &lastUserMessageAt); err != nil {
		return "", nil, err
	}
	if parentID.Valid {
		r.Child = &Child{ParentID: parentID.String, Name: name.String, Title: title.String}
	}
	if r.CreatedAt, err = parseTime(created); err != nil {
		return "", nil, err
	}
	if lastUserMessageAt.Valid {
		if r.LastUserMessageAt, err = parseTime(lastUserMessageAt.String); err != nil {
			return "", nil, err
		}
	}
	return workspaceID, r, nil
}

// loadWorkspaces reads the workspaces without their sessions. It closes its
// result set before it returns, so the caller's next query finds the store's
// one connection free.
func (s *Store) loadWorkspaces() ([]*Workspace, error) {
	rows, err := s.db.Query(`SELECT w.id, w.path, coalesce(n.name, ''), w.created_at
		FROM workspaces w LEFT JOIN workspace_names n ON n.workspace_id = w.id
		ORDER BY w.created_at, w.rowid`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	workspaces := []*Workspace{}
	for rows.Next() {
		w := &Workspace{Sessions: []*Session{}}
		var created string
		if err := rows.Scan(&w.ID, &w.Path, &w.Name, &created); err != nil {
			return nil, err
		}
		if w.CreatedAt, err = parseTime(created); err != nil {
			return nil, err
		}
		workspaces = append(workspaces, w)
	}
	return workspaces, rows.Err()
}

func (s *Store) AddWorkspace(w *Workspace) error {
	return withTx(s.db, func(tx *sql.Tx) error {
		if _, err := tx.Exec(`INSERT INTO workspaces (id, path, created_at) VALUES (?, ?, ?)`,
			w.ID, w.Path, formatTime(w.CreatedAt)); err != nil {
			return err
		}
		if w.Name != "" {
			_, err := tx.Exec(`INSERT INTO workspace_names (workspace_id, name) VALUES (?, ?)`, w.ID, w.Name)
			return err
		}
		return nil
	})
}

// SetWorkspaceName stores a workspace's name, or clears it when empty.
func (s *Store) SetWorkspaceName(workspaceID, name string) error {
	if name == "" {
		_, err := s.db.Exec(`DELETE FROM workspace_names WHERE workspace_id = ?`, workspaceID)
		return err
	}
	_, err := s.db.Exec(`INSERT INTO workspace_names (workspace_id, name) VALUES (?, ?)
		ON CONFLICT (workspace_id) DO UPDATE SET name = excluded.name`, workspaceID, name)
	return err
}

// AddSession stores a session, and with it a child session's child row and a
// session's title and worktree.
func (s *Store) AddSession(workspaceID string, r *Session) error {
	if !filepath.IsAbs(r.Directory) {
		return errors.New("session directory must be an absolute path")
	}
	if r.Child != nil && r.Worktree != "" {
		return errors.New("a child session cannot have a worktree")
	}
	return withTx(s.db, func(tx *sql.Tx) error {
		if _, err := tx.Exec(`INSERT INTO sessions (id, workspace_id, harness, model, effort, permission_mode, resume_token, created_at, directory)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			r.ID, workspaceID, r.Harness, r.Model, r.Effort, r.PermissionMode, r.ResumeToken, formatTime(r.CreatedAt), r.Directory); err != nil {
			return err
		}
		if c := r.Child; c != nil {
			if _, err := tx.Exec(`INSERT INTO children (session_id, parent_id, name, title) VALUES (?, ?, ?, ?)`,
				r.ID, c.ParentID, c.Name, c.Title); err != nil {
				return err
			}
		}
		if r.Title != "" {
			if _, err := tx.Exec(`INSERT INTO titles (session_id, title) VALUES (?, ?)`, r.ID, r.Title); err != nil {
				return err
			}
		}
		if r.Worktree != "" {
			if _, err := tx.Exec(`INSERT INTO worktrees (session_id, worktree) VALUES (?, ?)`, r.ID, r.Worktree); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *Store) SaveSession(r *Session) error {
	_, err := s.db.Exec(`UPDATE sessions SET model = ?, effort = ?, permission_mode = ?, resume_token = ? WHERE id = ?`,
		r.Model, r.Effort, r.PermissionMode, r.ResumeToken, r.ID)
	return err
}

// SetTitle stores a top-level session's title, replacing any it had.
func (s *Store) SetTitle(sessionID, title string) error {
	_, err := s.db.Exec(`INSERT INTO titles (session_id, title) VALUES (?, ?)
		ON CONFLICT (session_id) DO UPDATE SET title = excluded.title`, sessionID, title)
	return err
}

// SetWorktreeBranch stores the branch a session's worktree was on when its
// folder was removed.
func (s *Store) SetWorktreeBranch(sessionID, branch string) error {
	_, err := s.db.Exec(`INSERT INTO worktree_branches (session_id, branch) VALUES (?, ?)
		ON CONFLICT (session_id) DO UPDATE SET branch = excluded.branch`, sessionID, branch)
	return err
}

// flagQuery changes a flag represented by a row in the named table.
func flagQuery(table string, set bool) string {
	if set {
		return `INSERT OR IGNORE INTO ` + table + ` (session_id) VALUES (?)`
	}
	return `DELETE FROM ` + table + ` WHERE session_id = ?`
}

// SetArchived archives or unarchives the sessions together.
func (s *Store) SetArchived(ids []string, archived bool) error {
	return execEach(s.db, flagQuery("archived", archived), ids, func(id string) []any { return []any{id} })
}

// SetPaused stores whether the user has paused the session.
func (s *Store) SetPaused(id string, paused bool) error {
	_, err := s.db.Exec(flagQuery("paused", paused), id)
	return err
}

// SetPinned pins or unpins the session.
func (s *Store) SetPinned(id string, pinned bool) error {
	_, err := s.db.Exec(flagQuery("pinned", pinned), id)
	return err
}

func (s *Store) DeleteWorkspace(id string) error {
	_, err := s.db.Exec(`DELETE FROM workspaces WHERE id = ?`, id)
	return err
}

func (s *Store) DeleteSession(id string) error {
	_, err := s.db.Exec(`DELETE FROM sessions WHERE id = ?`, id)
	return err
}

// AddEvent records the event and returns its history position, which grows
// with each event the session records.
func (s *Store) AddEvent(sessionID string, e Event) (int64, error) {
	res, err := s.db.Exec(`INSERT INTO events (session_id, created_at, data, marks_unread) VALUES (?, ?, ?, ?)`,
		sessionID, formatTime(e.CreatedAt), string(e.Data), e.MarksUnread)
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

// SetRead moves the session's read position forward to position. It never
// moves it back.
func (s *Store) SetRead(sessionID string, position int64) error {
	_, err := s.db.Exec(`INSERT INTO reads (session_id, position) VALUES (?, ?)
		ON CONFLICT (session_id) DO UPDATE SET position = max(position, excluded.position)`, sessionID, position)
	return err
}

func (s *Store) Events(sessionID string) ([]Event, error) {
	rows, err := s.db.Query(`SELECT created_at, data, marks_unread FROM events WHERE session_id = ? ORDER BY id`, sessionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	events := []Event{}
	for rows.Next() {
		var created, data string
		var marksUnread bool
		if err := rows.Scan(&created, &data, &marksUnread); err != nil {
			return nil, err
		}
		at, err := parseTime(created)
		if err != nil {
			return nil, err
		}
		events = append(events, Event{CreatedAt: at, Data: []byte(data), MarksUnread: marksUnread})
	}
	return events, rows.Err()
}

// ToolCalled reports whether the session's history records a call of the
// named tool.
func (s *Store) ToolCalled(sessionID, toolName string) (bool, error) {
	var called bool
	err := s.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM events WHERE session_id = ?
		AND json_extract(data, '$.type') = 'tool_use' AND json_extract(data, '$.tool_name') = ?)`, sessionID, toolName).Scan(&called)
	return called, err
}

// LastEvent returns the data of the session's latest event, or nil when it
// has none.
func (s *Store) LastEvent(sessionID string) ([]byte, error) {
	var data string
	err := s.db.QueryRow(`SELECT data FROM events WHERE session_id = ? ORDER BY id DESC LIMIT 1`, sessionID).Scan(&data)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return []byte(data), err
}

// UserPrompts yields the text of each prompt event the user sent the session,
// which has no sender or reports, oldest first, "" for a prompt of images
// alone. The caller makes no other store call until it stops.
func (s *Store) UserPrompts(sessionID string) iter.Seq2[string, error] {
	scan := func(rows *sql.Rows, text *string) error { return rows.Scan(text) }
	return queryEach(s.db, scan, `SELECT coalesce(json_extract(data, '$.text'), '') FROM events
		WHERE session_id = ? AND `+directPrompt+` ORDER BY id`, sessionID)
}

// LatestEvents yields the data of the session's events of eventType, newest
// first. The caller makes no other store call until it stops.
func (s *Store) LatestEvents(sessionID, eventType string) iter.Seq2[[]byte, error] {
	scan := func(rows *sql.Rows, data *[]byte) error { return rows.Scan(data) }
	return queryEach(s.db, scan, `SELECT data FROM events WHERE session_id = ?
		AND json_extract(data, '$.type') = ? ORDER BY id DESC`, sessionID, eventType)
}

// queryEach yields each row of query, read by scan.
func queryEach[T any](db *sql.DB, scan func(*sql.Rows, *T) error, query string, args ...any) iter.Seq2[T, error] {
	return func(yield func(T, error) bool) {
		var zero T
		rows, err := db.Query(query, args...)
		if err != nil {
			yield(zero, err)
			return
		}
		defer rows.Close()
		for rows.Next() {
			var value T
			if err := scan(rows, &value); err != nil {
				yield(zero, err)
				return
			}
			if !yield(value, nil) {
				return
			}
		}
		if err := rows.Err(); err != nil {
			yield(zero, err)
		}
	}
}

// AddImages stores a session's images together.
func (s *Store) AddImages(sessionID string, images []Image) error {
	return execEach(s.db, `INSERT INTO images (id, session_id, mime_type, data) VALUES (?, ?, ?, ?)`, images, func(image Image) []any {
		return []any{image.ID, sessionID, image.MimeType, image.Data}
	})
}

// Image returns the session's image with the ID, or nil when it has none.
func (s *Store) Image(sessionID, id string) (*Image, error) {
	image := &Image{ID: id}
	err := s.db.QueryRow(`SELECT mime_type, data FROM images WHERE session_id = ? AND id = ?`, sessionID, id).
		Scan(&image.MimeType, &image.Data)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return image, err
}

// DeleteImages deletes the images with the IDs.
func (s *Store) DeleteImages(ids []string) error {
	return execEach(s.db, `DELETE FROM images WHERE id = ?`, ids, func(id string) []any { return []any{id} })
}

func execEach[T any](db *sql.DB, query string, items []T, args func(T) []any) error {
	return withTx(db, func(tx *sql.Tx) error {
		for _, item := range items {
			if _, err := tx.Exec(query, args(item)...); err != nil {
				return err
			}
		}
		return nil
	})
}

// Times are stored as fixed-width UTC RFC 3339 text, so they sort as text.
const timeLayout = "2006-01-02T15:04:05.000000000Z07:00"

func formatTime(t time.Time) string {
	return t.UTC().Format(timeLayout)
}

func parseTime(s string) (time.Time, error) {
	return time.Parse(timeLayout, s)
}
