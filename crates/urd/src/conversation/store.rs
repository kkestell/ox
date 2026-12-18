use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;

use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use ur_protocol::{ResponseBody, SessionInfo};

use super::Harness;
use super::session::{Item, Outcome, Session, Settings, State, Stop};

const SCHEMA: &str = "
CREATE TABLE sessions (
    id INTEGER PRIMARY KEY,
    directory TEXT NOT NULL,
    harness TEXT NOT NULL,
    state TEXT NOT NULL,
    settings TEXT,
    saved INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE items (
    session INTEGER NOT NULL REFERENCES sessions(id),
    position INTEGER NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY(session, position)
) STRICT, WITHOUT ROWID;
PRAGMA user_version = 7;";

pub(super) struct Store(Mutex<Connection>);

pub(super) struct Stopped {
    pub directory: String,
    pub harness: Harness,
    pub settings: Option<Settings>,
    pub saved: bool,
    pub items: Vec<Item>,
}

fn needs_schema(db: &Connection) -> Result<bool> {
    let version: i64 = db.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version == 0 && !db.prepare("SELECT 1 FROM sqlite_schema")?.exists([])? {
        return Ok(true);
    }
    ensure!(
        version == 7,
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

impl Store {
    pub fn open(path: &Path) -> Result<(Self, Vec<i64>)> {
        let mut db = Connection::open(path)?;
        let tx = db.transaction()?;
        if needs_schema(&tx)? {
            tx.execute_batch(SCHEMA)?;
        }
        let mut working = Vec::new();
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
                    working.push(id);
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
        Ok((Self(Mutex::new(db)), working))
    }

    pub fn summaries(&self) -> Result<BTreeMap<i64, SessionInfo>> {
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
            let harness = Harness::from_id(&row.get::<_, String>(2)?).context("unknown harness")?;
            let state = serde_json::from_str::<State>(&row.get::<_, String>(3)?)?;
            let settings = row
                .get::<_, Option<String>>(4)?
                .as_deref()
                .map(serde_json::from_str)
                .transpose()?;
            let mut info = SessionInfo {
                id,
                directory: row.get(1)?,
                harness: harness.name().into(),
                title: String::new(),
                settings,
                archived: row.get(6)?,
                state: state.summary(harness.interruptible()),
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
        Ok(result)
    }

    pub fn start(&self, directory: &str, harness: Harness) -> Result<i64> {
        let db = self.0.lock().unwrap();
        db.execute(
            "INSERT INTO sessions(directory, harness, state) VALUES (?, ?, ?)",
            params![
                directory,
                harness.id(),
                serde_json::to_string(&State::Stopped(Stop::Parked))?
            ],
        )?;
        Ok(db.last_insert_rowid())
    }

    pub fn load(&self, id: i64) -> Result<Stopped> {
        let db = self.0.lock().unwrap();
        let (directory, harness, settings, saved, archived) = db.query_row(
            "SELECT directory, harness, settings, saved, archived FROM sessions WHERE id=?",
            [id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, bool>(3)?,
                    row.get::<_, bool>(4)?,
                ))
            },
        )?;
        ensure!(!archived, "session is archived");
        Ok(Stopped {
            directory,
            harness: Harness::from_id(&harness).context("unknown harness")?,
            settings: settings.as_deref().map(serde_json::from_str).transpose()?,
            saved,
            items: items(&db, id)?,
        })
    }

    pub fn harness(&self, id: i64) -> Result<Harness> {
        let db = self.0.lock().unwrap();
        let sql = "SELECT harness FROM sessions WHERE id=?";
        let harness: Option<String> = db.query_row(sql, [id], |row| row.get(0)).optional()?;
        Harness::from_id(&harness.with_context(|| format!("no session {id}"))?)
            .context("unknown harness")
    }

    /// Store the settings a stopped session starts with.
    pub fn configure(&self, id: i64, settings: &Settings) -> Result<()> {
        let changed = self.0.lock().unwrap().execute(
            "UPDATE sessions SET settings=? WHERE id=? AND NOT archived",
            params![serde_json::to_string(settings)?, id],
        )?;
        ensure!(changed == 1, "session is archived");
        Ok(())
    }

    pub fn archive(&self, id: i64, archived: bool) -> Result<()> {
        let changed = self.0.lock().unwrap().execute(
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
            "UPDATE sessions SET state=?, settings=?, saved=saved OR ?, archived=? WHERE id=?",
            params![
                serde_json::to_string(&session.state)?,
                session
                    .settings
                    .as_ref()
                    .map(serde_json::to_string)
                    .transpose()?,
                session.saved,
                session.archived,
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
