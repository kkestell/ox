//! Durable output and the offsets from which to resume draining.

use std::path::Path;
use std::sync::Mutex;

use anyhow::{Result, bail, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use ur_protocol::{ChildExit, ExitRecord, HolderInfo, HolderStatus};

const SCHEMA: &str = "
CREATE TABLE holders (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    pid INTEGER NOT NULL,
    child INTEGER NOT NULL,
    build TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('running', 'exited', 'lost')),
    stored INTEGER NOT NULL DEFAULT 0,
    exit_code INTEGER,
    exit_signal INTEGER,
    CHECK ((status = 'exited') = (exit_code IS NOT NULL OR exit_signal IS NOT NULL)),
    CHECK (exit_code IS NULL OR exit_signal IS NULL)
) STRICT;
CREATE TABLE output (
    holder TEXT NOT NULL REFERENCES holders (id),
    offset INTEGER NOT NULL,
    bytes BLOB NOT NULL,
    PRIMARY KEY (holder, offset)
) STRICT, WITHOUT ROWID;
PRAGMA user_version = 1;";

pub struct Store {
    db: Mutex<Option<Connection>>,
}

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        let mut db = Connection::open(path)?;
        let version: i64 = db.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        ensure!(
            matches!(version, 0 | 1),
            "ur.db has version {version}, which this urd does not know"
        );
        db.execute_batch("PRAGMA journal_mode = WAL")?;
        if version == 0 {
            let tx = db.transaction()?;
            tx.execute_batch(SCHEMA)?;
            tx.commit()?;
        }
        Ok(Self {
            db: Mutex::new(Some(db)),
        })
    }

    fn with_db<T>(&self, f: impl FnOnce(&mut Connection) -> Result<T>) -> Result<T> {
        let mut db = self.db.lock().unwrap();
        f(db.as_mut().expect("close keeps the lock"))
    }

    /// Finish any in-flight write, then block later calls until process exit.
    pub fn close(&self) -> Result<()> {
        let mut guard = self.db.lock().unwrap();
        let db = guard.take().unwrap();
        std::mem::forget(guard);
        db.close().map_err(|(_, error)| error.into())
    }

    pub fn holders(&self) -> Result<Vec<HolderInfo>> {
        self.with_db(|db| {
            let mut query = db.prepare(
                "SELECT id, pid, child, build, stored, status, exit_code, exit_signal
                 FROM holders ORDER BY seq",
            )?;
            let mut rows = query.query([])?;
            let mut holders = Vec::new();
            while let Some(row) = rows.next()? {
                let stored = u64::try_from(row.get::<_, i64>(4)?)?;
                let status = match row.get::<_, String>(5)?.as_str() {
                    "running" => HolderStatus::Running,
                    "lost" => HolderStatus::Lost,
                    "exited" => {
                        let exit = match row.get(6)? {
                            Some(code) => ChildExit::Code(code),
                            None => ChildExit::Signal(row.get(7)?),
                        };
                        HolderStatus::Exited {
                            exit: ExitRecord { exit, end: stored },
                        }
                    }
                    other => bail!("unknown holder status {other}"),
                };
                holders.push(HolderInfo {
                    id: row.get(0)?,
                    pid: row.get(1)?,
                    child: row.get(2)?,
                    build: row.get(3)?,
                    stored,
                    status,
                });
            }
            Ok(holders)
        })
    }

    pub fn insert(&self, holder: &HolderInfo) -> Result<()> {
        self.with_db(|db| {
            db.execute(
                "INSERT INTO holders (id, pid, child, build, status) VALUES (?, ?, ?, ?, 'running')",
                params![holder.id, holder.pid, holder.child, holder.build],
            )?;
            Ok(())
        })
    }

    /// Neither a gap nor a repeat may advance the stored offset.
    pub fn append(&self, id: &str, offset: u64, bytes: &[u8]) -> Result<()> {
        let offset = i64::try_from(offset)?;
        let end = offset
            .checked_add(i64::try_from(bytes.len())?)
            .ok_or_else(|| anyhow::anyhow!("output too long"))?;
        self.with_db(|db| {
            let tx = db.transaction()?;
            let changed = tx.execute(
                "UPDATE holders SET stored = ? WHERE id = ? AND stored = ? AND status = 'running'",
                params![end, id, offset],
            )?;
            ensure!(
                changed == 1 && end > offset,
                "unexpected output at {offset} for {id}"
            );
            tx.execute(
                "INSERT INTO output (holder, offset, bytes) VALUES (?, ?, ?)",
                params![id, offset, bytes],
            )?;
            tx.commit()?;
            Ok(())
        })
    }

    pub fn finish(&self, id: &str, status: HolderStatus) -> Result<()> {
        self.with_db(|db| {
            let changed = match status {
                HolderStatus::Running => bail!("holder {id} has not finished"),
                HolderStatus::Lost => db.execute(
                    "UPDATE holders SET status = 'lost' WHERE id = ? AND status = 'running'",
                    [id],
                )?,
                HolderStatus::Exited { exit } => {
                    let (code, signal) = match exit.exit {
                        ChildExit::Code(n) => (Some(n), None),
                        ChildExit::Signal(n) => (None, Some(n)),
                    };
                    db.execute(
                        "UPDATE holders SET status = 'exited', exit_code = ?, exit_signal = ?
                                WHERE id = ? AND stored = ? AND status = 'running'",
                        params![code, signal, id, i64::try_from(exit.end)?],
                    )?
                }
            };
            ensure!(changed == 1, "unexpected end for holder {id}");
            Ok(())
        })
    }

    /// Return the suffix of the chunk containing `offset`.
    pub fn read(&self, id: &str, offset: u64) -> Result<Option<Vec<u8>>> {
        let offset = i64::try_from(offset)?;
        self.with_db(|db| {
            let chunk: Option<(i64, Vec<u8>)> = db
                .query_row(
                    "SELECT offset, bytes FROM output WHERE holder = ? AND offset <= ?
                 ORDER BY offset DESC LIMIT 1",
                    params![id, offset],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;
            let Some((start, mut bytes)) = chunk else {
                return Ok(None);
            };
            let skip = usize::try_from(offset - start)?;
            if skip >= bytes.len() {
                return Ok(None);
            }
            bytes.drain(..skip);
            Ok(Some(bytes))
        })
    }
}

#[cfg(test)]
mod tests {
    use tempfile::TempDir;

    use super::*;

    const ID: &str = "abcdefgh";

    fn running() -> (TempDir, Store) {
        let dir = tempfile::tempdir_in("/tmp").unwrap();
        let store = Store::open(&dir.path().join("ur.db")).unwrap();
        store
            .insert(&HolderInfo {
                id: ID.into(),
                pid: 1,
                child: 2,
                build: "dev".into(),
                status: HolderStatus::Running,
                stored: 0,
            })
            .unwrap();
        store.append(ID, 0, b"tick 1\n").unwrap();
        store.append(ID, 7, b"tick 2\n").unwrap();
        (dir, store)
    }

    #[test]
    fn append_stores_only_at_the_stored_offset() {
        let (_dir, store) = running();
        store.append(ID, 20, b"gap").unwrap_err();
        store.append(ID, 7, b"repeat").unwrap_err();
        assert_eq!(store.holders().unwrap()[0].stored, 14);
        assert_eq!(store.read(ID, 20).unwrap(), None);
        assert_eq!(store.read(ID, 7).unwrap().unwrap(), b"tick 2\n");
        assert_eq!(store.read(ID, 0).unwrap().unwrap(), b"tick 1\n");
    }

    #[test]
    fn read_returns_stored_bytes_from_any_offset() {
        let (_dir, store) = running();
        for offset in 0..14 {
            let end = if offset < 7 { 7 } else { 14 };
            assert_eq!(
                store.read(ID, offset as u64).unwrap().unwrap(),
                &b"tick 1\ntick 2\n"[offset..end]
            );
        }
        assert_eq!(store.read(ID, 14).unwrap(), None);
    }

    #[test]
    fn finish_needs_the_exit_record_to_end_at_the_stored_offset() {
        let (_dir, store) = running();
        let exited = |end| HolderStatus::Exited {
            exit: ExitRecord {
                exit: ChildExit::Code(7),
                end,
            },
        };
        store.finish(ID, exited(15)).unwrap_err();
        assert_eq!(store.holders().unwrap()[0].status, HolderStatus::Running);
        store.finish(ID, exited(14)).unwrap();
        assert_eq!(store.holders().unwrap()[0].status, exited(14));
        store.close().unwrap();
    }

    #[test]
    fn open_refuses_an_unknown_version() {
        let dir = tempfile::tempdir_in("/tmp").unwrap();
        let path = dir.path().join("ur.db");
        let db = Connection::open(&path).unwrap();
        db.execute_batch("PRAGMA user_version = 2").unwrap();
        let error = Store::open(&path)
            .err()
            .expect("accepted an unknown version");
        assert_eq!(
            error.to_string(),
            "ur.db has version 2, which this urd does not know"
        );
        assert_eq!(
            db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            2
        );
    }
}
