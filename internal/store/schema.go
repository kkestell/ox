package store

import "database/sql"

const schema = `
CREATE TABLE IF NOT EXISTS workspaces (
	id         TEXT PRIMARY KEY,
	path       TEXT NOT NULL UNIQUE,
	created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workspace_names (
	workspace_id TEXT PRIMARY KEY REFERENCES workspaces ON DELETE CASCADE,
	name         TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
	id              TEXT PRIMARY KEY,
	workspace_id    TEXT NOT NULL REFERENCES workspaces ON DELETE CASCADE,
	harness         TEXT NOT NULL,
	model           TEXT NOT NULL,
	effort          TEXT NOT NULL,
	permission_mode TEXT NOT NULL,
	resume_token    TEXT NOT NULL,
	created_at      TEXT NOT NULL,
	directory       TEXT NOT NULL,
	launch_directory TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
	id         INTEGER PRIMARY KEY,
	session_id TEXT NOT NULL REFERENCES sessions ON DELETE CASCADE,
	created_at TEXT NOT NULL,
	data       TEXT NOT NULL,
	marks_unread INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS children (
	session_id TEXT PRIMARY KEY REFERENCES sessions ON DELETE CASCADE,
	parent_id  TEXT NOT NULL REFERENCES sessions,
	name       TEXT NOT NULL,
	title      TEXT NOT NULL,
	UNIQUE (parent_id, name)
);
DROP TABLE IF EXISTS creators;
CREATE TABLE IF NOT EXISTS archived (
	session_id TEXT PRIMARY KEY REFERENCES sessions ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS pinned (
	session_id TEXT PRIMARY KEY REFERENCES sessions ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS paused (
	session_id TEXT PRIMARY KEY REFERENCES sessions ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS titles (
	session_id TEXT PRIMARY KEY REFERENCES sessions ON DELETE CASCADE,
	title      TEXT NOT NULL
);
DROP TABLE IF EXISTS worktrees;
DROP TABLE IF EXISTS worktree_branches;
CREATE TABLE IF NOT EXISTS images (
	id         TEXT PRIMARY KEY,
	session_id TEXT NOT NULL REFERENCES sessions ON DELETE CASCADE,
	mime_type  TEXT NOT NULL,
	data       BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS events_session ON events (session_id, id);
CREATE INDEX IF NOT EXISTS images_session ON images (session_id);
`

// readsSchema stores how far the user has read each session.
const readsSchema = `
CREATE TABLE reads (
	session_id TEXT PRIMARY KEY REFERENCES sessions ON DELETE CASCADE,
	position   INTEGER NOT NULL
);
`

// migrate creates the tables a database lacks. A database that predates read
// positions has each of its sessions start out read, through its latest event.
func migrate(db *sql.DB) error {
	return withTx(db, func(tx *sql.Tx) error {
		if _, err := tx.Exec(schema); err != nil {
			return err
		}
		// Keep the old unread positions for existing history. New events carry
		// the session owner's unread decision, including the reply audience.
		var exists bool
		if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM pragma_table_info('events') WHERE name = 'marks_unread')`).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			if _, err := tx.Exec(`ALTER TABLE events ADD COLUMN marks_unread INTEGER NOT NULL DEFAULT 0`); err != nil {
				return err
			}
			if _, err := tx.Exec(`UPDATE events SET marks_unread = 1
				WHERE json_extract(data, '$.type') IN ('result', 'exited') AND json_extract(data, '$.result.quiet') IS NOT TRUE`); err != nil {
				return err
			}
		}
		// A session that predates moving directories launched where it works.
		if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM pragma_table_info('sessions') WHERE name = 'launch_directory')`).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			if _, err := tx.Exec(`ALTER TABLE sessions ADD COLUMN launch_directory TEXT NOT NULL DEFAULT ''`); err != nil {
				return err
			}
			if _, err := tx.Exec(`UPDATE sessions SET launch_directory = directory`); err != nil {
				return err
			}
		}
		if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'reads')`).Scan(&exists); err != nil || exists {
			return err
		}
		if _, err := tx.Exec(readsSchema); err != nil {
			return err
		}
		_, err := tx.Exec(`INSERT INTO reads (session_id, position) SELECT session_id, max(id) FROM events GROUP BY session_id`)
		return err
	})
}
