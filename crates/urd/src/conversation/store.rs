use std::path::Path;
use std::sync::Mutex;

use anyhow::{Result, ensure};
use rusqlite::{Connection, params};

use super::session::{End, Item, Outcome, Session, State};

const SCHEMA: &str = "
CREATE TABLE sessions (
    id INTEGER PRIMARY KEY,
    directory TEXT NOT NULL,
    holder TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL,
    model TEXT
) STRICT;
CREATE TABLE items (
    session INTEGER NOT NULL REFERENCES sessions(id),
    position INTEGER NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY(session, position)
) STRICT, WITHOUT ROWID;
PRAGMA user_version = 2;";

pub(super) struct Store(Mutex<Connection>);

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        let mut db = Connection::open(path)?;
        let version: i64 = db.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        let tx = db.transaction()?;
        if version == 0 && !tx.prepare("SELECT 1 FROM sqlite_schema")?.exists([])? {
            tx.execute_batch(SCHEMA)?;
        } else {
            ensure!(version == 2, "unsupported ur.db version {version}");
            let mut query = tx.prepare(
                "SELECT id, state FROM sessions WHERE json_type(state, '$.Ended') IS NULL",
            )?;
            let open = query
                .query_map([], |row| {
                    Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            for (id, state) in open {
                let state = serde_json::from_str::<State>(&state)?;
                if matches!(
                    state,
                    State::Working(_)
                        | State::Interrupting(_)
                        | State::Ending { working: true, .. }
                ) {
                    let mut items = tx.prepare(
                        "SELECT position, body FROM items WHERE session=? ORDER BY position DESC",
                    )?;
                    let mut rows = items.query([id])?;
                    let mut next = None;
                    while let Some(row) = rows.next()? {
                        let position: i64 = row.get(0)?;
                        next.get_or_insert(position + 1);
                        let mut item: Item = serde_json::from_str(&row.get::<_, String>(1)?)?;
                        if matches!(item, Item::Outcome(_)) {
                            break;
                        }
                        if item.close() {
                            tx.execute(
                                "UPDATE items SET body=? WHERE session=? AND position=?",
                                params![serde_json::to_string(&item)?, id, position],
                            )?;
                        }
                    }
                    tx.execute(
                        "INSERT INTO items VALUES (?, ?, ?)",
                        params![
                            id,
                            next.unwrap_or(0),
                            serde_json::to_string(&Item::Outcome(Outcome::Interrupted))?
                        ],
                    )?;
                }
                tx.execute(
                    "UPDATE sessions SET state=? WHERE id=?",
                    params![serde_json::to_string(&State::Ended(End::Interrupted))?, id],
                )?;
            }
        }
        tx.commit()?;
        Ok(Self(Mutex::new(db)))
    }

    pub fn owns(&self, holder: &str) -> Result<bool> {
        Ok(self
            .0
            .lock()
            .unwrap()
            .prepare("SELECT 1 FROM sessions WHERE holder=?")?
            .exists([holder])?)
    }

    pub fn start(&self, directory: &str, holder: &str) -> Result<i64> {
        let db = self.0.lock().unwrap();
        db.execute(
            "INSERT INTO sessions(directory, holder, state) VALUES (?, ?, ?)",
            params![directory, holder, serde_json::to_string(&State::Starting)?],
        )?;
        Ok(db.last_insert_rowid())
    }

    pub fn save(&self, id: i64, session: &mut Session) -> Result<()> {
        session.dirty.sort_unstable();
        session.dirty.dedup();
        let mut db = self.0.lock().unwrap();
        let tx = db.transaction()?;
        tx.execute(
            "UPDATE sessions SET state=?, model=? WHERE id=?",
            params![
                serde_json::to_string(&session.state)?,
                session
                    .model
                    .as_ref()
                    .map(serde_json::to_string)
                    .transpose()?,
                id
            ],
        )?;
        for &index in &session.dirty {
            tx.execute(
                "INSERT OR REPLACE INTO items VALUES (?, ?, ?)",
                params![
                    id,
                    i64::try_from(index)?,
                    serde_json::to_string(&session.items[index])?
                ],
            )?;
        }
        tx.commit()?;
        session.dirty.clear();
        Ok(())
    }
}
