use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;

use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use ur_protocol::{ResponseBody, SessionInfo};

use super::session::{Item, Outcome, Prompt, Session, Setting, State, Stop};

/// The prompt that continues work the previous `urd` stopped.
const CONTINUE: &str = "Ur restarted during your work. Continue where you left off.";

// AUTOINCREMENT, so no prompt takes the ID of one an agent may still hold.
const SCHEMA: &str = "
CREATE TABLE sessions (
    id INTEGER PRIMARY KEY,
    directory TEXT NOT NULL,
    harness TEXT NOT NULL,
    state TEXT NOT NULL,
    settings TEXT NOT NULL DEFAULT '[]',
    conversation TEXT,
    archived INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE items (
    session INTEGER NOT NULL REFERENCES sessions(id),
    position INTEGER NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY(session, position)
) STRICT, WITHOUT ROWID;
CREATE TABLE inbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session INTEGER NOT NULL REFERENCES sessions(id),
    text TEXT NOT NULL
) STRICT;
PRAGMA user_version = 10;";

pub(super) struct Store(Mutex<Connection>);

pub(super) struct Stopped {
    pub directory: String,
    pub harness: String,
    pub settings: Vec<Setting>,
    pub conversation: Option<String>,
    pub items: Vec<Item>,
    pub waiting: Vec<Prompt>,
}

fn needs_schema(db: &Connection) -> Result<bool> {
    let version: i64 = db.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version == 0 && !db.prepare("SELECT 1 FROM sqlite_schema")?.exists([])? {
        return Ok(true);
    }
    ensure!(
        version == 10,
        "unsupported ur.db version {version}; keep this database and use a version of Ur that supports it"
    );
    Ok(false)
}

fn items(db: &Connection, id: i64) -> Result<Vec<Item>> {
    let mut query = db.prepare("SELECT body FROM items WHERE session=? ORDER BY position")?;
    let mut items = Vec::new();
    for row in query.query_map([id], |row| row.get::<_, String>(0))? {
        items.push(serde_json::from_str(&row?)?);
    }
    Ok(items)
}

fn waiting(db: &Connection, id: i64) -> Result<Vec<Prompt>> {
    let mut query = db.prepare("SELECT id, text FROM inbox WHERE session=? ORDER BY id")?;
    let prompts = query.query_map([id], |row| {
        Ok(Prompt {
            id: row.get(0)?,
            text: row.get(1)?,
        })
    })?;
    Ok(prompts.collect::<rusqlite::Result<_>>()?)
}

impl Store {
    /// Open the database and mark the sessions the previous `urd` left running interrupted.
    /// Returns those with prompts waiting, which include one to continue any work it stopped.
    pub fn open(path: &Path) -> Result<(Self, Vec<i64>)> {
        let mut db = Connection::open(path)?;
        let tx = db.transaction()?;
        if needs_schema(&tx)? {
            tx.execute_batch(SCHEMA)?;
        }
        let mut resume = Vec::new();
        {
            let mut query = tx.prepare(
                "SELECT id, state FROM sessions WHERE json_type(state, '$.Stopped') IS NULL",
            )?;
            let open = query
                .query_map([], |row| {
                    Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            for (id, state) in open {
                let state = serde_json::from_str::<State>(&state)?;
                if matches!(state, State::Working(_)) {
                    // Ahead of the prompts that were waiting for the agent.
                    tx.execute(
                        "INSERT INTO inbox SELECT min(0, COALESCE(min(id), 0)) - 1, ?, ? FROM inbox",
                        params![id, CONTINUE],
                    )?;
                }
                if !waiting(&tx, id)?.is_empty() {
                    resume.push(id);
                }
                if matches!(
                    state,
                    State::Working(_)
                        | State::Interrupting(_)
                        | State::Stopping { working: true, .. }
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
                        if super::session::close(&mut item, Some(&Stop::Interrupted)) {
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
                    params![
                        serde_json::to_string(&State::Stopped(Stop::Interrupted))?,
                        id
                    ],
                )?;
            }
        }
        tx.commit()?;
        Ok((Self(Mutex::new(db)), resume))
    }

    /// Every session, with the name `name` gives its harness's ID.
    pub fn summaries(&self, name: impl Fn(&str) -> String) -> Result<BTreeMap<i64, SessionInfo>> {
        let db = self.0.lock().unwrap();
        let mut query = db.prepare(
            "SELECT id, directory, harness, state, settings,
                (SELECT body FROM items WHERE session=id AND json_type(body,'$.User') IS NOT NULL
                 ORDER BY position LIMIT 1), archived FROM sessions",
        )?;
        let mut rows = query.query([])?;
        let mut result = BTreeMap::new();
        while let Some(row) = rows.next()? {
            let id = row.get(0)?;
            let state = serde_json::from_str::<State>(&row.get::<_, String>(3)?)?;
            let settings = serde_json::from_str(&row.get::<_, String>(4)?)?;
            let mut info = SessionInfo {
                id,
                directory: row.get(1)?,
                harness: name(&row.get::<_, String>(2)?),
                title: String::new(),
                settings,
                archived: row.get(6)?,
                state: state.summary(),
            };
            if let Some(body) = row.get::<_, Option<String>>(5)?
                && let Item::User(text) = serde_json::from_str(&body)?
            {
                info.title = super::session::title(&text);
            }
            result.insert(id, info);
        }
        Ok(result)
    }

    pub fn history(&self, id: i64) -> Result<Vec<ResponseBody>> {
        let db = self.0.lock().unwrap();
        ensure!(
            db.prepare(
                "SELECT 1 FROM sessions WHERE id=? AND json_type(state,'$.Stopped') IS NOT NULL"
            )?
            .exists([id])?,
            "no stopped session {id}"
        );
        let mut query =
            db.prepare("SELECT position, body FROM items WHERE session=? ORDER BY position")?;
        let mut rows = query.query([id])?;
        let mut result = Vec::new();
        while let Some(row) = rows.next()? {
            result.push(ResponseBody::Item {
                position: usize::try_from(row.get::<_, i64>(0)?)?,
                item: serde_json::from_str(&row.get::<_, String>(1)?)?,
            });
        }
        let waiting = waiting(&db, id)?;
        if !waiting.is_empty() {
            result.push(super::session::queued(&waiting));
        }
        Ok(result)
    }

    pub fn start(&self, directory: &str, harness: &str) -> Result<i64> {
        let db = self.0.lock().unwrap();
        db.execute(
            "INSERT INTO sessions(directory, harness, state) VALUES (?, ?, ?)",
            params![
                directory,
                harness,
                serde_json::to_string(&State::Stopped(Stop::Parked))?
            ],
        )?;
        Ok(db.last_insert_rowid())
    }

    pub fn load(&self, id: i64) -> Result<Stopped> {
        let db = self.0.lock().unwrap();
        let (directory, harness, settings, conversation, archived) = db.query_row(
            "SELECT directory, harness, settings, conversation, archived FROM sessions WHERE id=?",
            [id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, bool>(4)?,
                ))
            },
        )?;
        ensure!(!archived, "session is archived");
        Ok(Stopped {
            directory,
            harness,
            settings: serde_json::from_str(&settings)?,
            conversation,
            items: items(&db, id)?,
            waiting: waiting(&db, id)?,
        })
    }

    /// Save a prompt for session `id` to take, and return the prompt's ID.
    pub fn enqueue(&self, id: i64, text: &str) -> Result<i64> {
        self.0
            .lock()
            .unwrap()
            .query_row(
                "INSERT INTO inbox(session, text) SELECT id, ? FROM sessions
                    WHERE id=? AND NOT archived RETURNING id",
                params![text, id],
                |row| row.get(0),
            )
            .optional()?
            .context("session is archived")
    }

    /// Delete a prompt no agent has been offered.
    pub fn withdraw(&self, prompt: i64) -> Result<()> {
        let db = self.0.lock().unwrap();
        db.execute("DELETE FROM inbox WHERE id=?", [prompt])?;
        Ok(())
    }

    /// The prompts waiting for session `id`'s agent, oldest first.
    pub fn waiting(&self, id: i64) -> Result<Vec<Prompt>> {
        waiting(&self.0.lock().unwrap(), id)
    }

    /// Store the settings a stopped session applies when its agent next starts.
    pub fn configure(&self, id: i64, settings: &[Setting]) -> Result<()> {
        let changed = self.0.lock().unwrap().execute(
            "UPDATE sessions SET settings=? WHERE id=? AND NOT archived",
            params![serde_json::to_string(settings)?, id],
        )?;
        ensure!(changed == 1, "session is archived");
        Ok(())
    }

    /// Archive session `id`, unless a prompt is waiting for its agent, or unarchive it.
    pub fn archive(&self, id: i64, archived: bool) -> Result<()> {
        let db = self.0.lock().unwrap();
        ensure!(
            !archived || waiting(&db, id)?.is_empty(),
            "a prompt is waiting for this session"
        );
        let changed = db.execute(
            "UPDATE sessions SET archived=? WHERE id=?",
            params![archived, id],
        )?;
        ensure!(changed == 1, "no session {id}");
        Ok(())
    }

    pub fn save(&self, id: i64, session: &mut Session) -> Result<()> {
        session.dirty.sort_unstable();
        session.dirty.dedup();
        let mut db = self.0.lock().unwrap();
        let tx = db.transaction()?;
        tx.execute(
            "UPDATE sessions SET state=?, settings=?, conversation=COALESCE(?, conversation) WHERE id=?",
            params![
                serde_json::to_string(&session.state)?,
                serde_json::to_string(&session.settings)?,
                session.conversation,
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
        for prompt in &session.taken {
            tx.execute("DELETE FROM inbox WHERE id=?", [prompt])?;
        }
        if session.cancelled {
            tx.execute("DELETE FROM inbox WHERE session=?", [id])?;
        }
        tx.commit()?;
        session.dirty.clear();
        session.taken.clear();
        session.cancelled = false;
        Ok(())
    }
}
