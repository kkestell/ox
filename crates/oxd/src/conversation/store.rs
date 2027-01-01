use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use anyhow::{Context, Result, bail, ensure};
use ox_protocol::{
    ApprovalMode, ChildName, FoundItem, HarnessModel, JobInfo, JobRun, McpServer, McpServerDraft,
    McpServerInfo, Output, Passage, Purpose, ResponseBody, Schedule, ServerName, SessionInfo, Span,
    Workspace,
};
use rusqlite::{Connection, OptionalExtension, params};

use super::phrase::Phrase;
use super::session::{
    Author, Image, ImageData, Item, Message, Outcome, Outputs, Prompt, Session, Setting, State,
    Stop,
};
use super::title::Title;
#[cfg(test)]
use super::title::Titler;
use super::words::Words;

/// Why another session can't reach a paused one.
const PAUSED: &str = "the user stopped this session; it takes no messages until they prompt it";

/// Why a queued prompt can't change.
const TAKEN: &str = "the prompt is no longer queued";

/// The prompt that continues work the previous `oxd` stopped.
const CONTINUE: &str = "Ox restarted during your work. Continue where you left off.";

/// Reads what may have been said in a session, newest first. Tool calls are most of a conversation,
/// and never found, so they stay unparsed.
const SAID: &str = "SELECT position, body FROM items WHERE session=? AND body NOT LIKE '{\"Tool\"%'
    ORDER BY position DESC";

// AUTOINCREMENT, so no prompt takes the ID of one an agent may still hold, and no session that
// of one that failed to start.
const SCHEMA: &str = "
CREATE TABLE sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    parent INTEGER REFERENCES sessions(id),
    name TEXT NOT NULL,
    origin TEXT NOT NULL,
    directory TEXT NOT NULL,
    harness TEXT NOT NULL,
    state TEXT NOT NULL,
    settings TEXT NOT NULL DEFAULT '[]',
    pending TEXT NOT NULL DEFAULT '{}',
    conversation TEXT,
    archived INTEGER NOT NULL DEFAULT 0,
    paused INTEGER NOT NULL DEFAULT 0,
    mode TEXT NOT NULL,
    unread TEXT,
    title TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE UNIQUE INDEX names ON sessions(COALESCE(parent, 0), name);
CREATE TABLE items (
    session INTEGER NOT NULL REFERENCES sessions(id),
    position INTEGER NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY(session, position)
) STRICT, WITHOUT ROWID;
-- What the tool calls in the items did, by the work and ID of each.
CREATE TABLE outputs (
    session INTEGER NOT NULL REFERENCES sessions(id),
    work INTEGER NOT NULL,
    call TEXT NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY(session, work, call)
) STRICT, WITHOUT ROWID;
CREATE TABLE inbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session INTEGER NOT NULL REFERENCES sessions(id),
    message TEXT NOT NULL,
    -- Whether it waits to begin a turn of its own.
    queued INTEGER NOT NULL DEFAULT 0
) STRICT;
-- The contents of the images of messages and tool calls. An inbox row takes its images with it
-- unless the agent took the message, which leaves them to the conversation.
CREATE TABLE images (
    id TEXT PRIMARY KEY,
    inbox INTEGER REFERENCES inbox(id) ON DELETE CASCADE,
    data TEXT NOT NULL
) STRICT;
CREATE INDEX untaken ON images(inbox);
-- The models the user chose for each purpose, in the order they are listed. No row means none.
CREATE TABLE chosen_models (purpose TEXT PRIMARY KEY, models TEXT NOT NULL) STRICT, WITHOUT ROWID;
-- Where the user starts sessions, with what they call each if not by its folder's name.
CREATE TABLE workspaces (path TEXT PRIMARY KEY, name TEXT) STRICT, WITHOUT ROWID;
INSERT INTO sqlite_sequence VALUES ('sessions', 0);";

/// What changed the format of `SCHEMA` since, in order, each with the `user_version` of a database
/// that has it. Add to the end, and change none that was installed: each runs once in every
/// database, new ones too. A database from before the first has a lower version or none.
const MIGRATIONS: [(i64, &str); 7] = [
    (
        25,
        "
-- The pull requests of sessions, until they are merged or closed, by address: those that agents
-- opened, and those the user started a session for. Each has what the agent was told of it, or
-- null until Ox sees how one that the user started on stands.
CREATE TABLE pull_requests (
    url TEXT PRIMARY KEY,
    session INTEGER NOT NULL REFERENCES sessions(id),
    told TEXT NOT NULL
) STRICT, WITHOUT ROWID;",
    ),
    (
        26,
        "
-- The user's key for Brave Search, in its only row, if they saved one.
CREATE TABLE search_key (one INTEGER PRIMARY KEY CHECK (one=1), key TEXT NOT NULL) STRICT;",
    ),
    (
        27,
        "
-- The user's MCP servers. Agents get the tools of those that are on. The arguments are a list and
-- the variables an object, both in JSON.
CREATE TABLE mcp_servers (
    name TEXT PRIMARY KEY,
    command TEXT NOT NULL,
    args TEXT NOT NULL,
    env TEXT NOT NULL,
    \"on\" INTEGER NOT NULL
) STRICT, WITHOUT ROWID;",
    ),
    (
        28,
        "
-- The commands that agents scheduled, and in JSON, when and how the last run of each ended, or null
-- before one has. AUTOINCREMENT, so none takes the ID of one an agent may still know.
CREATE TABLE jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session INTEGER NOT NULL REFERENCES sessions(id),
    directory TEXT NOT NULL,
    schedule TEXT NOT NULL,
    command TEXT NOT NULL,
    description TEXT NOT NULL,
    last TEXT NOT NULL
) STRICT;",
    ),
    (
        29,
        "
-- Ox no longer follows pull requests. The news of them that it told agents stays, as messages.
DROP TABLE pull_requests;
UPDATE items SET body = json_set(body,
        '$.Message.from', json_object('Session', 'GitHub'),
        '$.Message.text', json_extract(body, '$.Message.text') || ' '
            || json_extract(body, '$.Message.from.PullRequest.url'))
    WHERE json_type(body, '$.Message.from.PullRequest') IS NOT NULL;
UPDATE inbox SET message = json_set(message,
        '$.from', json_object('Session', 'GitHub'),
        '$.text', json_extract(message, '$.text') || ' '
            || json_extract(message, '$.from.PullRequest.url'))
    WHERE json_type(message, '$.from.PullRequest') IS NOT NULL;",
    ),
    (
        30,
        "
-- The percentage of its context window that each session's conversation takes up, if its agent told.
ALTER TABLE sessions ADD COLUMN context INTEGER;",
    ),
    (
        31,
        "
-- Who gave each session its title, in JSON.
ALTER TABLE sessions ADD COLUMN titler TEXT NOT NULL DEFAULT '\"Prompt\"';
UPDATE sessions SET titler='\"Agent\"' WHERE EXISTS (SELECT 1 FROM items
    WHERE session=sessions.id AND body LIKE '{\"Tool\"%'
        AND json_extract(body, '$.Tool.name')='rename_session'
        AND json_extract(body, '$.Tool.status')='Succeeded');",
    ),
];

/// Bring the format of the database up to date.
fn migrate(db: &Connection) -> Result<()> {
    if !db.prepare("SELECT 1 FROM sqlite_schema")?.exists([])? {
        db.execute_batch(SCHEMA)?;
    }
    let current: i64 = db.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    for (version, change) in MIGRATIONS {
        if version > current {
            db.execute_batch(change)
                .with_context(|| format!("updating ox.db to version {version}"))?;
            db.pragma_update(None, "user_version", version)?;
        }
    }
    Ok(())
}

pub(super) struct Store {
    path: PathBuf,
    db: Mutex<Connection>,
}

/// What a session's agent is started with.
pub(super) struct Setup {
    pub parent: Option<i64>,
    /// Where it started, and its agent runs.
    pub origin: String,
    /// Where its tools work.
    pub directory: String,
    pub harness: String,
    pub settings: Vec<Setting>,
    /// The values the user chose since for the settings with these IDs.
    pub pending: BTreeMap<String, String>,
    /// The ID of what the user has yet to see, if anything.
    pub unread: Option<String>,
}

pub(super) struct Stopped {
    pub setup: Setup,
    pub conversation: Option<String>,
    pub title: Title,
    pub context: Option<u32>,
    pub items: Vec<Item>,
    pub outputs: Outputs,
    pub waiting: Vec<Prompt>,
}

/// A session to add.
pub(super) struct NewSession<'a> {
    /// Its ID, from [`Store::reserve`].
    pub id: i64,
    /// Its parent and the name that gave it, if it is a child.
    pub child: Option<(i64, &'a ChildName)>,
    pub directory: &'a str,
    /// ID of its harness.
    pub harness: &'a str,
    pub mode: ApprovalMode,
    pub state: State,
    pub settings: &'a [Setting],
    /// The conversation its agent reported it saved, to resume.
    pub conversation: Option<&'a str>,
    /// The first message its agent takes.
    pub message: &'a Message<ImageData>,
}

fn items(db: &Connection, id: i64) -> Result<Vec<Item>> {
    let mut query = db.prepare("SELECT body FROM items WHERE session=? ORDER BY position")?;
    let mut items = Vec::new();
    for row in query.query_map([id], |row| row.get::<_, String>(0))? {
        items.push(serde_json::from_str(&row?)?);
    }
    Ok(items)
}

/// The work of session `id` that started each command whose end waits for its agent, even while
/// it is paused.
fn commands(db: &Connection, id: i64) -> Result<Vec<usize>> {
    let mut query = db.prepare(
        "SELECT json_extract(message, '$.from.Command.work') FROM inbox
            WHERE session=? AND json_type(message, '$.from.Command') IS NOT NULL",
    )?;
    let mut works = Vec::new();
    for work in query.query_map([id], |row| row.get::<_, i64>(0))? {
        works.push(usize::try_from(work?)?);
    }
    Ok(works)
}

fn outputs(db: &Connection, id: i64) -> Result<Outputs> {
    let mut query = db.prepare("SELECT work, call, body FROM outputs WHERE session=?")?;
    let mut rows = query.query([id])?;
    let mut outputs = Outputs::new();
    while let Some(row) = rows.next()? {
        let work = usize::try_from(row.get::<_, i64>(0)?)?;
        let output = serde_json::from_str::<Output>(&row.get::<_, String>(2)?)?;
        outputs.insert((work, row.get(1)?), output);
    }
    Ok(outputs)
}

fn waiting(db: &Connection, id: i64) -> Result<Vec<Prompt>> {
    let mut query = db.prepare(
        "SELECT inbox.id, message, queued FROM inbox JOIN sessions ON sessions.id=session
            WHERE session=? AND NOT paused AND NOT archived ORDER BY inbox.id",
    )?;
    let mut rows = query.query([id])?;
    let mut prompts = Vec::new();
    while let Some(row) = rows.next()? {
        prompts.push(Prompt {
            id: row.get(0)?,
            message: serde_json::from_str(&row.get::<_, String>(1)?)?,
            queued: row.get(2)?,
        });
    }
    Ok(prompts)
}

fn no_mcp_server(name: &ServerName) -> String {
    format!("there is no server {}", name.as_str())
}

/// The user's MCP servers by name, and whether each is on.
fn mcp_servers(db: &Connection) -> Result<Vec<(McpServer, bool)>> {
    let mut query =
        db.prepare("SELECT name, command, args, env, \"on\" FROM mcp_servers ORDER BY name")?;
    let mut rows = query.query([])?;
    let mut servers = Vec::new();
    while let Some(row) = rows.next()? {
        let server = McpServer {
            name: ServerName::try_from(row.get::<_, String>(0)?).map_err(anyhow::Error::msg)?,
            command: row.get(1)?,
            args: serde_json::from_str(&row.get::<_, String>(2)?)?,
            env: serde_json::from_str(&row.get::<_, String>(3)?)?,
        };
        servers.push((server, row.get(4)?));
    }
    Ok(servers)
}

/// The setup of session `id`, unless it is archived.
fn setup(db: &Connection, id: i64) -> Result<Setup> {
    let (parent, directory, harness, settings, pending, archived, unread, origin) = db.query_row(
        "SELECT parent, directory, harness, settings, pending, archived, unread, origin
            FROM sessions WHERE id=?",
        [id],
        |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, bool>(5)?,
                row.get(6)?,
                row.get(7)?,
            ))
        },
    )?;
    ensure!(!archived, "session is archived");
    Ok(Setup {
        parent,
        origin,
        directory,
        harness,
        settings: serde_json::from_str(&settings)?,
        pending: serde_json::from_str(&pending)?,
        unread,
    })
}

/// Save `text` for the parent of session `id`, if it has one.
fn report(db: &Connection, id: i64, text: &str) -> Result<()> {
    let (parent, name) = db.query_row(
        "SELECT parent, name FROM sessions WHERE id=?",
        [id],
        |row| Ok((row.get::<_, Option<i64>>(0)?, row.get(1)?)),
    )?;
    if let Some(parent) = parent {
        let message = Message {
            from: Author::Session(name),
            text: text.into(),
            images: Vec::new(),
            skill: None,
        };
        add(db, parent, &message, false)?;
    }
    Ok(())
}

/// `message` with new IDs for its images, to save their contents by.
fn identified(message: &Message<ImageData>) -> Message {
    let images = message.images.iter().map(|image| Image {
        id: uuid::Uuid::new_v4().to_string(),
        media_type: image.media_type,
    });
    Message {
        from: message.from.clone(),
        text: message.text.clone(),
        images: images.collect(),
        skill: message.skill.clone(),
    }
}

/// Save the `contents` of `images`, those of `prompt`.
fn attach(db: &Connection, prompt: i64, images: &[Image], contents: &[ImageData]) -> Result<()> {
    for (image, contents) in images.iter().zip(contents) {
        db.execute(
            "INSERT INTO images VALUES (?, ?, ?)",
            params![image.id, prompt, contents.base64],
        )?;
    }
    Ok(())
}

/// Save `message` and the contents of its images for session `id` to take.
fn add(db: &Connection, id: i64, message: &Message<ImageData>, queued: bool) -> Result<Prompt> {
    let saved = identified(message);
    db.execute(
        "INSERT INTO inbox(session, message, queued) VALUES (?, ?, ?)",
        params![id, serde_json::to_string(&saved)?, queued],
    )?;
    let prompt = db.last_insert_rowid();
    attach(db, prompt, &saved.images, &message.images)?;
    Ok(Prompt {
        id: prompt,
        message: saved,
        queued,
    })
}

fn title(db: &Connection, id: i64) -> Result<Title> {
    let sql = "SELECT title, titler FROM sessions WHERE id=?";
    let (text, by) = db.query_row(sql, [id], |row| Ok((row.get(0)?, row.get::<_, String>(1)?)))?;
    let by = serde_json::from_str(&by)?;
    Ok(Title { text, by })
}

fn delete_job(db: &Connection, job: i64) -> Result<()> {
    db.execute("DELETE FROM jobs WHERE id=?", [job])?;
    Ok(())
}

/// Whether session `id` is paused, unless it is archived.
fn paused(db: &Connection, id: i64) -> Result<bool> {
    let sql = "SELECT archived, paused FROM sessions WHERE id=?";
    let (archived, paused): (bool, bool) = db
        .query_row(sql, [id], |row| Ok((row.get(0)?, row.get(1)?)))
        .optional()?
        .with_context(|| format!("no session {id}"))?;
    ensure!(!archived, "session is archived");
    Ok(paused)
}

/// Drop the user's prompts waiting for session `id` and hold its other messages until the user's
/// next prompt.
fn pause(db: &Connection, id: i64) -> Result<()> {
    // The user's prompts and any to continue the work, whose authors have no details.
    db.execute(
        "DELETE FROM inbox WHERE session=? AND json_type(message,'$.from')='text'",
        [id],
    )?;
    db.execute("UPDATE sessions SET paused=1 WHERE id=?", [id])?;
    Ok(())
}

/// Whether `parent`, or no session, has a child called `name`.
fn named(db: &Connection, parent: Option<i64>, name: &str) -> Result<bool> {
    let mut query = db.prepare("SELECT 1 FROM sessions WHERE parent IS ? AND name=?")?;
    Ok(query.exists(params![parent, name])?)
}

fn add_workspace(db: &Connection, path: &str) -> Result<()> {
    db.execute("INSERT OR IGNORE INTO workspaces(path) VALUES (?)", [path])?;
    Ok(())
}

impl Store {
    /// Open the database, bring its format up to date and mark the sessions the previous `oxd` left running interrupted.
    /// Returns those with messages to take, which include one to continue any work it stopped,
    /// except where the agent last failed: only a child's report or a new message tries that
    /// one again.
    pub fn open(path: &Path) -> Result<(Self, Vec<i64>)> {
        let mut db = Connection::open(path)?;
        db.pragma_update(None, "foreign_keys", true)?;
        let tx = db.transaction()?;
        migrate(&tx)?;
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
                    // Ahead of the messages that were waiting for the agent.
                    let message: Message = Message {
                        from: Author::Ox,
                        text: CONTINUE.into(),
                        images: Vec::new(),
                        skill: None,
                    };
                    tx.execute(
                        "INSERT INTO inbox(id, session, message) SELECT min(0, COALESCE(min(id), 0)) - 1, ?, ? FROM inbox",
                        params![id, serde_json::to_string(&message)?],
                    )?;
                }
                if matches!(
                    state,
                    State::Working(_)
                        | State::Interrupting(_)
                        | State::Stopping { working: true, .. }
                ) {
                    let mut query = tx.prepare(
                        "SELECT position, body FROM items WHERE session=? ORDER BY position DESC",
                    )?;
                    let mut rows = query.query([id])?;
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
                    // Continued work reports once it ends.
                    if !matches!(state, State::Working(_))
                        && let Some(text) =
                            super::session::report(&items(&tx, id)?, &commands(&tx, id)?)
                    {
                        report(&tx, id, &text)?;
                    }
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
        let resume = tx
            .prepare(
                "SELECT DISTINCT session FROM inbox JOIN sessions ON sessions.id=session
                    WHERE NOT paused AND NOT archived
                    AND (COALESCE(json_type(state, '$.Stopped.Failed'),
                            json_type(state, '$.Stopped.Exited')) IS NULL
                        OR parent IS NULL AND json_type(message, '$.from.Session') IS NOT NULL)",
            )?
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        tx.commit()?;
        // So a session's load delays no other session's save.
        db.execute_batch("PRAGMA journal_mode = WAL")?;
        let store = Self {
            path: path.into(),
            db: Mutex::new(db),
        };
        Ok((store, resume))
    }

    /// Every session.
    pub fn summaries(&self) -> Result<BTreeMap<i64, SessionInfo>> {
        let db = self.db.lock().unwrap();
        let mut query = db.prepare(
            "SELECT id, directory, harness, state, settings, origin, archived, parent, name, paused,
                mode, pending, unread, title, context FROM sessions",
        )?;
        let mut rows = query.query([])?;
        let mut result = BTreeMap::new();
        while let Some(row) = rows.next()? {
            let id = row.get(0)?;
            let state = serde_json::from_str::<State>(&row.get::<_, String>(3)?)?;
            let settings = serde_json::from_str(&row.get::<_, String>(4)?)?;
            let info = SessionInfo {
                id,
                parent: row.get(7)?,
                name: row.get(8)?,
                origin: row.get(5)?,
                directory: row.get(1)?,
                harness: row.get(2)?,
                title: row.get(13)?,
                settings,
                pending: serde_json::from_str(&row.get::<_, String>(11)?)?,
                refused: None,
                context: row.get(14)?,
                archived: row.get(6)?,
                paused: row.get(9)?,
                mode: serde_json::from_str(&row.get::<_, String>(10)?)?,
                asking: false,
                unread: row.get(12)?,
                processes: Vec::new(),
                jobs: Vec::new(),
                state: state.summary(),
            };
            result.insert(id, info);
        }
        Ok(result)
    }

    /// The rows that show `span` of stopped session `id`'s conversation, and with its newest items
    /// the messages waiting.
    pub fn history(&self, id: i64, span: Span) -> Result<Vec<ResponseBody>> {
        let db = self.db.lock().unwrap();
        ensure!(
            db.prepare(
                "SELECT 1 FROM sessions WHERE id=? AND json_type(state,'$.Stopped') IS NOT NULL"
            )?
            .exists([id])?,
            "no stopped session {id}"
        );
        let mut rows = super::session::rows(&items(&db, id)?, &outputs(&db, id)?, span);
        if let Span::Newest(_) = span {
            rows.extend(super::session::untaken(&waiting(&db, id)?));
        }
        Ok(rows)
    }

    /// An ID for a session to add, which no other gets.
    pub fn reserve(&self) -> Result<i64> {
        let sql = "UPDATE sqlite_sequence SET seq=seq+1 WHERE name='sessions' RETURNING seq";
        Ok((self.db.lock().unwrap()).query_row(sql, [], |row| row.get(0))?)
    }

    /// Add a session, and return its name and its first message. One that is no child is named
    /// after its directory, which becomes a workspace.
    pub fn create(&self, new: &NewSession) -> Result<(String, Prompt)> {
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction()?;
        let name = if let Some((parent, name)) = new.child {
            let name = name.as_str();
            ensure!(
                !named(&tx, Some(parent), name)?,
                "you already have a child named {name}"
            );
            name.to_owned()
        } else {
            let folder = Path::new(new.directory).file_name().unwrap_or_default();
            let folder = folder
                .to_string_lossy()
                .replace(|c| !ChildName::allows(c), "-");
            let mut number = 1;
            while named(&tx, None, &format!("{folder}-{number}"))? {
                number += 1;
            }
            add_workspace(&tx, new.directory)?;
            format!("{folder}-{number}")
        };
        tx.execute(
            "INSERT INTO sessions(id, parent, name, origin, directory, harness, state, settings,
                conversation, mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                new.id,
                new.child.map(|(parent, _)| parent),
                name,
                new.directory,
                new.directory,
                new.harness,
                serde_json::to_string(&new.state)?,
                serde_json::to_string(new.settings)?,
                new.conversation,
                serde_json::to_string(&new.mode)?
            ],
        )?;
        let first = add(&tx, new.id, new.message, false)?;
        tx.commit()?;
        Ok((name, first))
    }

    /// Every workspace, by path.
    pub fn workspaces(&self) -> Result<Vec<Workspace>> {
        let db = self.db.lock().unwrap();
        let mut query = db.prepare("SELECT path, name FROM workspaces ORDER BY path")?;
        let workspaces = query.query_map([], |row| {
            Ok(Workspace {
                path: row.get(0)?,
                name: row.get(1)?,
            })
        })?;
        Ok(workspaces.collect::<rusqlite::Result<_>>()?)
    }

    /// Make the directory at `path` a workspace, if it isn't one.
    pub fn add_workspace(&self, path: &str) -> Result<()> {
        add_workspace(&self.db.lock().unwrap(), path)
    }

    /// Call the workspace at `path` by `name`, or else by its folder's.
    pub fn rename_workspace(&self, path: &str, name: Option<&str>) -> Result<()> {
        let sql = "UPDATE workspaces SET name=? WHERE path=?";
        let changed = (self.db.lock().unwrap()).execute(sql, [name, Some(path)])?;
        ensure!(changed == 1, "no workspace {path}");
        Ok(())
    }

    /// Drop the workspace at `path`, unless a session that is no child started there.
    pub fn remove_workspace(&self, path: &str) -> Result<()> {
        let sql = "DELETE FROM workspaces WHERE path=?1
            AND NOT EXISTS (SELECT 1 FROM sessions WHERE origin=?1 AND parent IS NULL)";
        let changed = (self.db.lock().unwrap()).execute(sql, [path])?;
        ensure!(changed == 1, "no workspace {path} without sessions");
        Ok(())
    }

    /// The models the user chose for `purpose`.
    pub fn chosen_models(&self, purpose: Purpose) -> Result<Vec<HarnessModel>> {
        let db = self.db.lock().unwrap();
        let query = "SELECT models FROM chosen_models WHERE purpose=?";
        let models: Option<String> = db
            .query_row(query, [serde_json::to_string(&purpose)?], |row| row.get(0))
            .optional()?;
        models.map_or(Ok(Vec::new()), |models| Ok(serde_json::from_str(&models)?))
    }

    /// Replace the models the user chose for `purpose`.
    pub fn choose_models(&self, purpose: Purpose, models: &[HarnessModel]) -> Result<()> {
        self.db.lock().unwrap().execute(
            "INSERT OR REPLACE INTO chosen_models VALUES (?, ?)",
            [
                serde_json::to_string(&purpose)?,
                serde_json::to_string(models)?,
            ],
        )?;
        Ok(())
    }

    /// The user's key for Brave Search, if they saved one.
    pub fn search_key(&self) -> Result<Option<String>> {
        let db = self.db.lock().unwrap();
        let key = db.query_row("SELECT key FROM search_key", [], |row| row.get(0));
        Ok(key.optional()?)
    }

    /// Replace the user's key for Brave Search.
    pub fn save_search_key(&self, key: &str) -> Result<()> {
        let sql = "INSERT OR REPLACE INTO search_key VALUES (1, ?)";
        self.db.lock().unwrap().execute(sql, [key])?;
        Ok(())
    }

    /// Forget the user's key for Brave Search, if they saved one.
    pub fn remove_search_key(&self) -> Result<()> {
        let db = self.db.lock().unwrap();
        db.execute("DELETE FROM search_key", [])?;
        Ok(())
    }

    /// The user's MCP servers, by name.
    pub fn mcp_servers(&self) -> Result<Vec<McpServerInfo>> {
        let servers = mcp_servers(&self.db.lock().unwrap())?;
        let servers = servers.into_iter().map(|(server, on)| McpServerInfo {
            name: server.name,
            command: server.command,
            args: server.args,
            env: server.env.into_keys().collect(),
            on,
        });
        Ok(servers.collect())
    }

    /// How to run the MCP servers that are on.
    pub fn launch_mcp_servers(&self) -> Result<Vec<McpServer>> {
        let servers = mcp_servers(&self.db.lock().unwrap())?.into_iter();
        Ok(servers
            .filter_map(|(server, on)| on.then_some(server))
            .collect())
    }

    /// The server that `draft` is, with the values it keeps of the one it `replaces`.
    pub fn drafted_mcp_server(
        &self,
        replaces: Option<&ServerName>,
        draft: McpServerDraft,
    ) -> Result<McpServer> {
        let name = ServerName::try_from(draft.name).map_err(anyhow::Error::msg)?;
        let mut servers = mcp_servers(&self.db.lock().unwrap())?;
        let old = replaces.map(|name| {
            let old = servers.iter().position(|(server, _)| server.name == *name);
            let old = old.with_context(|| no_mcp_server(name))?;
            anyhow::Ok(servers.remove(old).0)
        });
        let kept = old.transpose()?.map(|old| old.env).unwrap_or_default();
        let taken = servers.iter().any(|(server, _)| server.name == name);
        ensure!(!taken, "there already is a server {}", name.as_str());
        let env = draft.env.into_iter().map(|(name, value)| {
            let value = value.or_else(|| kept.get(&name).cloned());
            let value = value.with_context(|| format!("{name} has no value"))?;
            Ok((name, value))
        });
        Ok(McpServer {
            name,
            command: draft.command,
            args: draft.args,
            env: env.collect::<Result<_>>()?,
        })
    }

    /// Save `server`, on, or in place of the one it `replaces`, on or off as that is.
    pub fn save_mcp_server(&self, replaces: Option<&ServerName>, server: &McpServer) -> Result<()> {
        let name = server.name.as_str();
        let (args, env) = (
            serde_json::to_string(&server.args)?,
            serde_json::to_string(&server.env)?,
        );
        let db = self.db.lock().unwrap();
        if let Some(old) = replaces {
            let changed = db.execute(
                "UPDATE mcp_servers SET name=?, command=?, args=?, env=? WHERE name=?",
                [name, &server.command, &args, &env, old.as_str()],
            )?;
            ensure!(changed == 1, no_mcp_server(old));
        } else {
            db.execute(
                "INSERT INTO mcp_servers VALUES (?, ?, ?, ?, 1)",
                [name, &server.command, &args, &env],
            )?;
        }
        Ok(())
    }

    /// Turn the MCP server `name` on or off.
    pub fn switch_mcp_server(&self, name: &ServerName, on: bool) -> Result<()> {
        let sql = "UPDATE mcp_servers SET \"on\"=? WHERE name=?";
        let changed = (self.db.lock().unwrap()).execute(sql, params![on, name.as_str()])?;
        ensure!(changed == 1, no_mcp_server(name));
        Ok(())
    }

    /// Forget the MCP server `name`, if there is one.
    pub fn remove_mcp_server(&self, name: &ServerName) -> Result<()> {
        let db = self.db.lock().unwrap();
        db.execute("DELETE FROM mcp_servers WHERE name=?", [name.as_str()])?;
        Ok(())
    }

    /// The setup of session `id`, unless it is archived.
    pub fn setup(&self, id: i64) -> Result<Setup> {
        setup(&self.db.lock().unwrap(), id)
    }

    /// Read session `id` on a connection of its own, so a long one holds up no other session.
    pub fn load(&self, id: i64) -> Result<Stopped> {
        let mut db = Connection::open(&self.path)?;
        let db = db.transaction()?;
        let sql = "SELECT conversation, context FROM sessions WHERE id=?";
        let (conversation, context) =
            db.query_row(sql, [id], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(Stopped {
            setup: setup(&db, id)?,
            conversation,
            title: title(&db, id)?,
            context,
            items: items(&db, id)?,
            outputs: outputs(&db, id)?,
            waiting: waiting(&db, id)?,
        })
    }

    /// The newest message to have every word of `text` in each session no other started, the newest
    /// session first. Reads on a connection of its own, so it holds up no session.
    pub fn search(&self, text: &str) -> Result<Vec<Passage>> {
        let words = Words::new(text)?;
        let mut db = Connection::open(&self.path)?;
        let db = db.transaction()?;
        let sessions = db
            .prepare("SELECT id FROM sessions WHERE parent IS NULL ORDER BY id DESC")?
            .query_map([], |row| row.get::<_, i64>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut query = db.prepare(SAID)?;
        let mut passages = Vec::new();
        for session in sessions {
            let mut rows = query.query([session])?;
            while let Some(row) = rows.next()? {
                let item = serde_json::from_str(row.get_ref(1)?.as_str()?)?;
                let Some((user, said)) = super::session::said(&item) else {
                    continue;
                };
                if let Some(excerpt) = words.excerpt(said) {
                    passages.push(Passage {
                        session,
                        position: usize::try_from(row.get::<_, i64>(0)?)?,
                        user,
                        excerpt,
                    });
                    break;
                }
            }
        }
        Ok(passages)
    }

    /// The items of session `id`'s conversation that have the phrase `text`, newest first. Reads on
    /// a connection of its own, so it holds up no session.
    pub fn find(&self, id: i64, text: &str) -> Result<Vec<FoundItem>> {
        let Some(phrase) = Phrase::new(text)? else {
            return Ok(Vec::new());
        };
        let db = Connection::open(&self.path)?;
        let mut query = db.prepare(SAID)?;
        let mut rows = query.query([id])?;
        let mut found = Vec::new();
        while let Some(row) = rows.next()? {
            let item = serde_json::from_str(row.get_ref(1)?.as_str()?)?;
            let count = match super::session::said(&item) {
                Some((true, typed)) => phrase.count(typed),
                Some((false, markdown)) => phrase.count_shown(markdown),
                None => 0,
            };
            if count > 0 {
                let position = usize::try_from(row.get::<_, i64>(0)?)?;
                found.push(FoundItem { position, count });
            }
        }
        Ok(found)
    }

    /// Save a message for session `id` to take, in a turn of its own if `queued`, and return the
    /// message's ID and whether the session was paused. The user's ends a pause, and another's is
    /// refused during one.
    pub fn enqueue(
        &self,
        id: i64,
        message: &Message<ImageData>,
        queued: bool,
    ) -> Result<(i64, bool)> {
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction()?;
        let paused = paused(&tx, id)?;
        if message.from == Author::User {
            tx.execute("UPDATE sessions SET paused=0 WHERE id=?", [id])?;
        } else {
            ensure!(!paused, PAUSED);
        }
        let prompt = add(&tx, id, message, queued)?;
        tx.commit()?;
        Ok((prompt.id, paused))
    }

    /// Replace `prompt`, queued for session `id`, by `message`.
    pub fn edit(&self, id: i64, prompt: i64, message: &Message<ImageData>) -> Result<()> {
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction()?;
        let saved = identified(message);
        let changed = tx.execute(
            "UPDATE inbox SET message=? WHERE id=? AND session=? AND queued",
            params![serde_json::to_string(&saved)?, prompt, id],
        )?;
        ensure!(changed == 1, TAKEN);
        tx.execute("DELETE FROM images WHERE inbox=?", [prompt])?;
        attach(&tx, prompt, &saved.images, &message.images)?;
        Ok(tx.commit()?)
    }

    /// Drop `prompt`, queued for session `id`.
    pub fn remove(&self, id: i64, prompt: i64) -> Result<()> {
        let sql = "DELETE FROM inbox WHERE id=? AND session=? AND queued";
        let changed = (self.db.lock().unwrap()).execute(sql, [prompt, id])?;
        ensure!(changed == 1, TAKEN);
        Ok(())
    }

    /// Save the contents of an image that a tool call reads or shows.
    pub fn keep(&self, contents: &ImageData) -> Result<Image> {
        let image = Image {
            id: uuid::Uuid::new_v4().to_string(),
            media_type: contents.media_type,
        };
        (self.db.lock().unwrap()).execute(
            "INSERT INTO images VALUES (?, NULL, ?)",
            params![image.id, contents.base64],
        )?;
        Ok(image)
    }

    /// The contents of image `id` in base64.
    pub fn image(&self, id: &str) -> Result<String> {
        let sql = "SELECT data FROM images WHERE id=?";
        (self.db.lock().unwrap())
            .query_row(sql, [id], |row| row.get(0))
            .optional()?
            .with_context(|| format!("no image {id}"))
    }

    /// Drop the messages waiting for session `id` from other sessions, unless it is paused.
    pub fn recall(&self, id: i64) -> Result<()> {
        let db = self.db.lock().unwrap();
        ensure!(!paused(&db, id)?, PAUSED);
        db.execute(
            "DELETE FROM inbox WHERE session=? AND json_type(message,'$.from.Session') IS NOT NULL",
            [id],
        )?;
        Ok(())
    }

    /// Save a message of Ox's own for session `id`, which a pause or archiving only holds back.
    pub fn notify(&self, id: i64, message: &Message<ImageData>) -> Result<()> {
        add(&self.db.lock().unwrap(), id, message, false).map(|_| ())
    }

    /// The jobs of every session, each with its session, in the order they were created. `next`
    /// says when a schedule comes.
    pub fn jobs(&self, next: impl Fn(&Schedule) -> u64) -> Result<Vec<(i64, JobInfo)>> {
        let db = self.db.lock().unwrap();
        let mut query = db.prepare(
            "SELECT session, id, directory, schedule, command, description, last FROM jobs
                ORDER BY id",
        )?;
        let mut rows = query.query([])?;
        let mut jobs = Vec::new();
        while let Some(row) = rows.next()? {
            let schedule = Schedule::try_from(row.get::<_, String>(3)?);
            let schedule = schedule.map_err(anyhow::Error::msg)?;
            let job = JobInfo {
                id: row.get(1)?,
                description: row.get(5)?,
                command: row.get(4)?,
                directory: row.get(2)?,
                next: next(&schedule),
                schedule,
                running: None,
                last: serde_json::from_str(&row.get::<_, String>(6)?)?,
            };
            jobs.push((row.get(0)?, job));
        }
        Ok(jobs)
    }

    /// Save `job`, which session `id`'s agent scheduled and has yet to get an ID. Returns that.
    pub fn add_job(&self, id: i64, job: &JobInfo) -> Result<i64> {
        let db = self.db.lock().unwrap();
        db.execute(
            "INSERT INTO jobs(session, directory, schedule, command, description, last)
                VALUES (?, ?, ?, ?, ?, 'null')",
            params![
                id,
                job.directory,
                job.schedule.as_str(),
                job.command,
                job.description
            ],
        )?;
        Ok(db.last_insert_rowid())
    }

    /// Whether `job`, one of session `id`'s, is not to run for now: while the session is archived
    /// or paused, after work that failed, which could fail again on every run, and while what the
    /// job last printed waits for the agent.
    pub fn job_holds(&self, id: i64, job: i64) -> Result<bool> {
        let sql = "SELECT archived OR paused
                OR EXISTS (SELECT 1 FROM inbox WHERE session=sessions.id
                    AND json_extract(message, '$.from.Job.job')=?2)
                OR (SELECT json_type(body, '$.Outcome.Failed') FROM items
                    WHERE session=sessions.id ORDER BY position DESC LIMIT 1) IS NOT NULL
            FROM sessions WHERE id=?1";
        let db = self.db.lock().unwrap();
        Ok(db.query_row(sql, [id, job], |row| row.get(0))?)
    }

    /// Save that the `last` run of `job` has ended, and any `message` of that for session `id`, its
    /// own, to take.
    pub fn job_ran(
        &self,
        id: i64,
        job: i64,
        last: &JobRun,
        message: Option<&Message<ImageData>>,
    ) -> Result<()> {
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction()?;
        let last = serde_json::to_string(last)?;
        tx.execute("UPDATE jobs SET last=? WHERE id=?", params![last, job])?;
        if let Some(message) = message {
            add(&tx, id, message, false)?;
        }
        Ok(tx.commit()?)
    }

    /// Delete `job`, and save the `message` that tells session `id`, its own, why.
    pub fn lose_job(&self, id: i64, job: i64, message: &Message<ImageData>) -> Result<()> {
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction()?;
        delete_job(&tx, job)?;
        add(&tx, id, message, false)?;
        Ok(tx.commit()?)
    }

    pub fn delete_job(&self, job: i64) -> Result<()> {
        delete_job(&self.db.lock().unwrap(), job)
    }

    /// Give the parent of session `id` a report no turn of the session made.
    pub fn report(&self, id: i64, text: &str) -> Result<()> {
        report(&self.db.lock().unwrap(), id, text)
    }

    /// Undo an [`enqueue`](Self::enqueue) of a message no agent has been offered.
    pub fn withdraw(&self, id: i64, prompt: i64, paused: bool) -> Result<()> {
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction()?;
        tx.execute("DELETE FROM inbox WHERE id=?", [prompt])?;
        tx.execute(
            "UPDATE sessions SET paused=? WHERE id=?",
            params![paused, id],
        )?;
        Ok(tx.commit()?)
    }

    /// The messages session `id`'s agent may take, oldest first: none while the session is
    /// paused or archived.
    pub fn waiting(&self, id: i64) -> Result<Vec<Prompt>> {
        waiting(&self.db.lock().unwrap(), id)
    }

    /// Store the values chosen for a stopped session, to apply once its agent next starts.
    pub fn configure(&self, id: i64, pending: &BTreeMap<String, String>) -> Result<()> {
        let changed = self.db.lock().unwrap().execute(
            "UPDATE sessions SET pending=? WHERE id=? AND NOT archived",
            params![serde_json::to_string(pending)?, id],
        )?;
        ensure!(changed == 1, "session is archived");
        Ok(())
    }

    /// Store the ID of what the user has yet to see of a stopped session, if anything.
    pub fn set_unread(&self, id: i64, unread: Option<&str>) -> Result<()> {
        let sql = "UPDATE sessions SET unread=? WHERE id=?";
        (self.db.lock().unwrap()).execute(sql, params![unread, id])?;
        Ok(())
    }

    pub fn set_directory(&self, id: i64, directory: &str) -> Result<()> {
        let sql = "UPDATE sessions SET directory=? WHERE id=?";
        (self.db.lock().unwrap()).execute(sql, params![directory, id])?;
        Ok(())
    }

    pub fn title(&self, id: i64) -> Result<Title> {
        title(&self.db.lock().unwrap(), id)
    }

    pub fn set_title(&self, id: i64, title: &Title) -> Result<()> {
        let sql = "UPDATE sessions SET title=?, titler=? WHERE id=?";
        let by = serde_json::to_string(&title.by)?;
        (self.db.lock().unwrap()).execute(sql, params![title.text, by, id])?;
        Ok(())
    }

    pub fn set_mode(&self, id: i64, mode: ApprovalMode) -> Result<()> {
        let changed = self.db.lock().unwrap().execute(
            "UPDATE sessions SET mode=? WHERE id=? AND NOT archived",
            params![serde_json::to_string(&mode)?, id],
        )?;
        ensure!(changed == 1, "session is archived");
        Ok(())
    }

    /// Archive session `id` and its children, unless one is busy, or unarchive them, unless
    /// its parent is archived. Returns their IDs.
    pub fn archive(&self, id: i64, archived: bool) -> Result<Vec<i64>> {
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction()?;
        // An idle agent is about to take any message. Without an agent, the user's prompts
        // still wait for one, and other sessions' stay for the next.
        let refusal = if archived {
            "SELECT name || ' is busy or has a message waiting' FROM sessions
                WHERE (id=?1 OR parent=?1) AND NOT archived
                AND (state<>'\"Ready\"' AND json_type(state, '$.Stopped') IS NULL
                    OR NOT paused AND EXISTS (SELECT 1 FROM inbox WHERE session=sessions.id
                        AND (state='\"Ready\"' OR json_extract(message, '$.from')='User')))"
        } else {
            "SELECT 'its parent, ' || parent.name || ', is archived' FROM sessions
                JOIN sessions parent ON parent.id=sessions.parent
                WHERE sessions.id=?1 AND parent.archived"
        };
        let refusal: Option<String> = tx.query_row(refusal, [id], |row| row.get(0)).optional()?;
        if let Some(refusal) = refusal {
            bail!(refusal);
        }
        let changed = tx
            .prepare("UPDATE sessions SET archived=?2 WHERE id=?1 OR parent=?1 RETURNING id")?
            .query_map(params![id, archived], |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        ensure!(!changed.is_empty(), "no session {id}");
        tx.commit()?;
        Ok(changed)
    }

    /// Delete the sessions in `family`, a parent before its children, none of which has an agent.
    pub fn delete(&self, family: &[i64]) -> Result<()> {
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction()?;
        for id in family.iter().rev() {
            for sql in [
                // Those of messages still in the inbox go with it.
                "DELETE FROM images WHERE id IN (
                    SELECT json_extract(value, '$.id')
                        FROM items, json_each(body, '$.Message.images') WHERE session=?1
                    UNION SELECT json_extract(body, '$.image.id') FROM outputs WHERE session=?1)",
                "DELETE FROM inbox WHERE session=?1",
                "DELETE FROM outputs WHERE session=?1",
                "DELETE FROM items WHERE session=?1",
                "DELETE FROM jobs WHERE session=?1",
                "DELETE FROM sessions WHERE id=?1",
            ] {
                tx.execute(sql, [id])?;
            }
        }
        Ok(tx.commit()?)
    }

    /// Save `session`, whose ID is `id`, and any report to its parent. `running` has the work that
    /// started each of its commands whose end is yet to become a message. Returns whether there
    /// was a report.
    pub fn save(&self, id: i64, session: &Session, running: Vec<usize>) -> Result<bool> {
        let unsaved = session.unsaved();
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction()?;
        tx.execute(
            "UPDATE sessions SET state=?, settings=?, pending=?, unread=?, title=?, titler=?,
                context=?, conversation=COALESCE(?, conversation) WHERE id=?",
            params![
                serde_json::to_string(&session.state)?,
                serde_json::to_string(&session.settings)?,
                serde_json::to_string(session.pending.values())?,
                session.unread(),
                session.title.text,
                serde_json::to_string(&session.title.by)?,
                session.context,
                session.conversation,
                id
            ],
        )?;
        for &index in &unsaved.items {
            tx.execute(
                "INSERT OR REPLACE INTO items VALUES (?, ?, ?)",
                params![
                    id,
                    i64::try_from(index)?,
                    serde_json::to_string(&session.items[index])?
                ],
            )?;
        }
        for key @ (work, call) in &unsaved.outputs {
            tx.execute(
                "INSERT OR REPLACE INTO outputs VALUES (?, ?, ?, ?)",
                params![
                    id,
                    i64::try_from(*work)?,
                    call,
                    serde_json::to_string(&session.outputs[key])?
                ],
            )?;
        }
        for prompt in &unsaved.taken {
            tx.execute("UPDATE images SET inbox=NULL WHERE inbox=?", [prompt])?;
            tx.execute("DELETE FROM inbox WHERE id=?", [prompt])?;
        }
        if unsaved.paused {
            pause(&tx, id)?;
        }
        let mut reports = Vec::new();
        if !unsaved.ended.is_empty() {
            let mut awaited = running;
            awaited.extend(commands(&tx, id)?);
            let ended = unsaved.ended.iter();
            reports.extend(ended.filter_map(|&outcome| {
                super::session::report(&session.items[..=outcome], &awaited)
            }));
        }
        reports.extend(unsaved.undelivered.clone());
        for text in &reports {
            report(&tx, id, text)?;
        }
        tx.commit()?;
        Ok(!reports.is_empty())
    }
}

#[test]
fn a_session_saves_while_another_loads() {
    let dir = tempfile::tempdir().unwrap();
    let (store, _) = Store::open(&dir.path().join("ox.db")).unwrap();
    let message = Message {
        from: Author::User,
        text: "hello".into(),
        images: Vec::new(),
        skill: None,
    };
    let id = store.reserve().unwrap();
    let new = NewSession {
        id,
        child: None,
        directory: "/project",
        harness: "ox",
        mode: ApprovalMode::Yolo,
        state: State::Stopped(Stop::Parked),
        settings: &[],
        conversation: None,
        message: &message,
    };
    store.create(&new).unwrap();
    let mut loading = Connection::open(&store.path).unwrap();
    let loading = loading.transaction().unwrap();
    setup(&loading, id).unwrap();
    store.enqueue(id, &message, false).unwrap();
}

#[test]
fn a_database_from_before_a_migration_keeps_its_data_and_is_updated_once() {
    let dir = tempfile::tempdir().unwrap();
    // One with a version from when Ox last numbered them, and one made since.
    for version in [24, 0] {
        let path = dir.path().join(format!("{version}.db"));
        let old = Connection::open(&path).unwrap();
        old.execute_batch(SCHEMA).unwrap();
        old.pragma_update(None, "user_version", version).unwrap();
        old.execute("INSERT INTO workspaces VALUES ('/project', NULL)", [])
            .unwrap();
        old.execute_batch(
            r#"INSERT INTO sessions(id, name, origin, directory, harness, state, mode)
                VALUES (1, 'project-1', '/project', '/project', 'ox', '{"Stopped":"Parked"}', '"Yolo"');
            INSERT INTO items VALUES (1, 0, '{"Message":{"from":"User","text":"Open it","images":[]}}'),
                (1, 1, '{"Message":{"from":{"PullRequest":{"url":"https://pull/7","account":"me"}},"text":"It was merged.","images":[]}}');
            INSERT INTO inbox(session, message)
                VALUES (1, '{"from":{"PullRequest":{"url":"https://pull/8","account":"me"}},"text":"It was closed.","images":[]}');"#,
        )
        .unwrap();
        drop(old);
        for _ in 0..2 {
            let (store, _) = Store::open(&path).unwrap();
            let stopped = store.load(1).unwrap();
            let taken = stopped.items.into_iter().map(|item| match item {
                Item::Message(message) => message,
                item => panic!("{item:?}"),
            });
            let waiting = stopped.waiting.into_iter().map(|prompt| prompt.message);
            let messages = taken.chain(waiting);
            let github = || Author::Session("GitHub".into());
            assert_eq!(
                messages
                    .map(|message| (message.from, message.text))
                    .collect::<Vec<_>>(),
                [
                    (Author::User, "Open it".into()),
                    (github(), "It was merged. https://pull/7".into()),
                    (github(), "It was closed. https://pull/8".into()),
                ]
            );
            let links = "SELECT 1 FROM sqlite_schema WHERE name='pull_requests'";
            let db = store.db.lock().unwrap();
            assert!(!db.prepare(links).unwrap().exists([]).unwrap());
            drop(db);
            assert_eq!(store.workspaces().unwrap()[0].path, "/project");
            assert_eq!(store.search_key().unwrap(), None);
            assert_eq!(store.mcp_servers().unwrap(), []);
            assert_eq!(store.jobs(|_| 0).unwrap(), []);
        }
    }
}

#[test]
fn only_titles_that_agents_gave_before_ox_wrote_any_are_theirs() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("ox.db");
    let old = Connection::open(&path).unwrap();
    old.execute_batch(SCHEMA).unwrap();
    for (id, status) in [(1, "Succeeded"), (2, "Failed")] {
        let session = "INSERT INTO sessions(id, name, origin, directory, harness, state, mode, title)
            VALUES (?1, ?1, '/project', '/project', 'ox', '{\"Stopped\":\"Parked\"}', '\"Yolo\"', 'Fix it')";
        old.execute(session, [id]).unwrap();
        let call = serde_json::json!({"Tool":{"id":"a", "name":"rename_session",
            "arguments":{"title":"Fix it"}, "status":status, "result":[]}});
        let item = "INSERT INTO items VALUES (?, 0, ?)";
        old.execute(item, params![id, call.to_string()]).unwrap();
    }
    drop(old);
    let (store, _) = Store::open(&path).unwrap();
    let titles = [1, 2].map(|id| store.title(id).unwrap());
    assert!(titles.iter().all(|title| title.text == "Fix it"));
    assert_eq!(
        titles.map(|title| title.by),
        [Titler::Agent, Titler::Prompt]
    );
}

#[test]
fn one_search_key_is_kept_until_it_is_removed() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("ox.db");
    let (store, _) = Store::open(&path).unwrap();
    store.save_search_key("old").unwrap();
    store.save_search_key("new").unwrap();
    drop(store);
    let (store, _) = Store::open(&path).unwrap();
    assert_eq!(store.search_key().unwrap().unwrap(), "new");
    store.remove_search_key().unwrap();
    assert_eq!(store.search_key().unwrap(), None);
}
