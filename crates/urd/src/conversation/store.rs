use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;

use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OpenFlags, params};
use ur_protocol::{HANDOFF, ResponseBody, SessionInfo};

use super::session::{Item, Outcome, Session, State, Stop, ToolStatus};
use super::{Conversation, Harness};

const SCHEMA: &str = "
CREATE TABLE sessions (
    id INTEGER PRIMARY KEY,
    directory TEXT NOT NULL,
    harness TEXT NOT NULL,
    holder TEXT UNIQUE,
    state TEXT NOT NULL,
    model TEXT,
    saved INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE items (
    session INTEGER NOT NULL REFERENCES sessions(id),
    position INTEGER NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY(session, position)
) STRICT, WITHOUT ROWID;
PRAGMA user_version = 5;";

pub(super) struct Store(Mutex<Connection>);

pub(super) struct Stopped {
    pub directory: String,
    pub harness: Harness,
    pub holder: Option<String>,
    pub model: Option<(String, String, String)>,
    pub saved: bool,
    pub items: Vec<Item>,
}

pub(super) struct Snapshot {
    offset: u64,
    live: String,
    open: Vec<(usize, String)>,
}

impl Conversation {
    pub fn snapshot(&self, id: i64, offset: u64, pending: usize) -> Result<Snapshot> {
        ensure!(
            matches!(self.session.state, State::Ready | State::Working(_))
                && pending == 0
                && self.agent.can_handoff(),
            "session {id} not ready for handoff; try again"
        );
        let mut open = Vec::new();
        for (index, item) in self.session.items.iter().enumerate().rev() {
            match item {
                Item::Outcome(_) => break,
                Item::Text {
                    complete: false, ..
                }
                | Item::Tool {
                    status: ToolStatus::Running,
                    ..
                } => {
                    open.push((index, serde_json::to_string(item)?));
                }
                _ => (),
            }
        }
        Ok(Snapshot {
            offset,
            live: serde_json::to_string(self)?,
            open,
        })
    }
}

pub(super) struct Resume {
    pub id: i64,
    pub holder: ur_hold::Id,
    pub conversation: Conversation,
    pub offset: u64,
}

fn needs_schema(db: &Connection) -> Result<bool> {
    let version: i64 = db.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version == 0 && !db.prepare("SELECT 1 FROM sqlite_schema")?.exists([])? {
        return Ok(true);
    }
    ensure!(
        version == 5,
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

pub(crate) fn check_database(path: &Path) -> Result<()> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    needs_schema(&db)?;
    Ok(())
}

impl Store {
    pub fn open(path: &Path) -> Result<(Self, Vec<Resume>)> {
        let mut db = Connection::open(path)?;
        let tx = db.transaction()?;
        if needs_schema(&tx)? {
            tx.execute_batch(SCHEMA)?;
        }
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS handoff (
            session INTEGER PRIMARY KEY REFERENCES sessions(id),
            format INTEGER NOT NULL, offset INTEGER NOT NULL, live TEXT NOT NULL
        ) STRICT;",
        )?;
        let mut resume = Vec::new();
        {
            let mut query = tx.prepare(
                "SELECT id, state, holder, offset, live FROM sessions
                 LEFT JOIN handoff ON session=id AND format=?
                 WHERE json_type(state, '$.Stopped') IS NULL",
            )?;
            let open = query
                .query_map([HANDOFF], |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Option<i64>>(3)?,
                        row.get::<_, Option<String>>(4)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            for (id, state, holder, offset, live) in open {
                if let (Some(offset), Some(live)) = (offset, live)
                    && let Ok(offset) = u64::try_from(offset)
                    && let Ok(mut conversation) = serde_json::from_str::<Conversation>(&live)
                {
                    conversation.session.items = items(&tx, id)?;
                    resume.push(Resume {
                        id,
                        holder: holder.parse()?,
                        conversation,
                        offset,
                    });
                    continue;
                }
                let state = serde_json::from_str::<State>(&state)?;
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
        tx.execute("DELETE FROM handoff", [])?;
        tx.commit()?;
        Ok((Self(Mutex::new(db)), resume))
    }

    pub fn summaries(&self) -> Result<BTreeMap<i64, SessionInfo>> {
        let db = self.0.lock().unwrap();
        let mut query = db.prepare(
            "SELECT id, directory, harness, state, model,
                (SELECT body FROM items WHERE session=id AND json_type(body,'$.User') IS NOT NULL
                 ORDER BY position LIMIT 1), archived FROM sessions",
        )?;
        let mut rows = query.query([])?;
        let mut result = BTreeMap::new();
        while let Some(row) = rows.next()? {
            let id = row.get(0)?;
            let harness = Harness::from_id(&row.get::<_, String>(2)?).context("unknown harness")?;
            let state = serde_json::from_str::<State>(&row.get::<_, String>(3)?)?;
            let model = row
                .get::<_, Option<String>>(4)?
                .as_deref()
                .map(serde_json::from_str)
                .transpose()?;
            let mut info = SessionInfo {
                id,
                directory: row.get(1)?,
                harness: harness.name().into(),
                title: String::new(),
                model,
                archived: row.get(6)?,
                state: state.summary(harness.interruptible()),
            };
            if let Some(body) = row.get::<_, Option<String>>(5)?
                && let Item::User(text) = serde_json::from_str(&body)?
            {
                info.title = super::session::title(&text);
            }
            super::session::bound_model(&mut info.model);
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

    pub fn prepare(&self, snapshots: Vec<(i64, Snapshot)>) -> Result<()> {
        let mut db = self.0.lock().unwrap();
        let tx = db.transaction()?;
        for (id, snapshot) in snapshots {
            tx.execute(
                "INSERT INTO handoff VALUES (?, ?, ?, ?)",
                params![id, HANDOFF, i64::try_from(snapshot.offset)?, snapshot.live],
            )?;
            for (index, item) in snapshot.open {
                tx.execute(
                    "INSERT OR REPLACE INTO items VALUES (?, ?, ?)",
                    params![id, i64::try_from(index)?, item],
                )?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn discard(&self) -> Result<()> {
        self.0.lock().unwrap().execute("DELETE FROM handoff", [])?;
        Ok(())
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

    pub fn set_holder(&self, id: i64, holder: &str) -> Result<()> {
        self.0.lock().unwrap().execute(
            "UPDATE sessions SET holder=? WHERE id=?",
            params![holder, id],
        )?;
        Ok(())
    }

    pub fn load(&self, id: i64) -> Result<Stopped> {
        let db = self.0.lock().unwrap();
        let (directory, harness, holder, model, saved, archived) = db.query_row(
            "SELECT directory, harness, holder, model, saved, archived FROM sessions WHERE id=?",
            [id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, bool>(4)?,
                    row.get::<_, bool>(5)?,
                ))
            },
        )?;
        ensure!(!archived, "session is archived");
        Ok(Stopped {
            directory,
            harness: Harness::from_id(&harness).context("unknown harness")?,
            holder,
            model: model.as_deref().map(serde_json::from_str).transpose()?,
            saved,
            items: items(&db, id)?,
        })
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
            "UPDATE sessions SET state=?, model=?, saved=saved OR ?, archived=? WHERE id=?",
            params![
                serde_json::to_string(&session.state)?,
                session
                    .model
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
