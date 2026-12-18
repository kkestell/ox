use std::io;
use std::net::Shutdown;
use std::sync::mpsc::{self, SyncSender};
use std::sync::{Arc, Mutex, Weak};
use std::thread;

use ur_protocol::{MAX_LINE, Response, ResponseBody, write_message};

use super::{Client, refusal};

pub(super) struct Streams {
    tx: SyncSender<Delivery>,
    sessions: Option<Arc<Watch>>,
    conversation: Option<Arc<Watch>>,
}

// Queued snapshot markers don't keep superseded conversations alive.
enum Delivery {
    Snapshot(Weak<Watch>),
    Changes(Weak<Watch>, Arc<[ResponseBody]>),
    Reply(Response),
}

pub(crate) struct Watch {
    id: u64,
    client: Arc<Client>,
    tx: SyncSender<Delivery>,
    snapshot: Mutex<Vec<ResponseBody>>,
}

impl Watch {
    pub fn snapshot(self: &Arc<Self>, mut rows: Vec<ResponseBody>) {
        rows.push(ResponseBody::SnapshotEnd);
        *self.snapshot.lock().unwrap() = rows;
        if self
            .tx
            .try_send(Delivery::Snapshot(Arc::downgrade(self)))
            .is_err()
        {
            let _ = self.client.stream.shutdown(Shutdown::Both);
        }
    }

    pub fn publish(watchers: &mut Vec<Weak<Self>>, changes: &Arc<[ResponseBody]>) {
        watchers.retain(|weak| {
            let Some(watch) = weak.upgrade() else {
                return false;
            };
            if watch
                .tx
                .try_send(Delivery::Changes(Weak::clone(weak), Arc::clone(changes)))
                .is_err()
            {
                let _ = watch.client.stream.shutdown(Shutdown::Both);
                return false;
            }
            true
        });
    }
}

impl Streams {
    pub fn new(client: &Arc<Client>) -> io::Result<Self> {
        let (tx, rx) = mpsc::sync_channel(64);
        let client = Arc::clone(client);
        thread::Builder::new().spawn(move || {
            for delivery in rx {
                let result = match delivery {
                    Delivery::Reply(reply) => client.send(reply.id, reply.body),
                    Delivery::Snapshot(weak) => {
                        let Some(watch) = weak.upgrade() else {
                            continue;
                        };
                        let rows = std::mem::take(&mut *watch.snapshot.lock().unwrap());
                        drop(watch);
                        client.write_rows(&weak, rows)
                    }
                    Delivery::Changes(weak, rows) => client.write_rows(&weak, rows.iter().cloned()),
                };
                if result.is_err() {
                    let _ = client.stream.shutdown(Shutdown::Both);
                    break;
                }
            }
        })?;
        Ok(Self {
            tx,
            sessions: None,
            conversation: None,
        })
    }

    pub fn subscribe(
        &mut self,
        client: &Arc<Client>,
        id: u64,
        session: Option<i64>,
    ) -> io::Result<()> {
        let watch = Arc::new(Watch {
            id,
            client: Arc::clone(client),
            tx: self.tx.clone(),
            snapshot: Mutex::default(),
        });
        let sessions = &client.holders.sessions;
        if let Some(session) = session {
            self.conversation = None;
            if let Err(error) = sessions.open_conversation(session, &watch) {
                return self.reply(id, refusal(&error));
            }
            self.conversation = Some(watch);
        } else {
            self.sessions = None;
            sessions.watch(&watch);
            self.sessions = Some(watch);
        }
        Ok(())
    }

    pub fn reply(&self, id: u64, body: ResponseBody) -> io::Result<()> {
        self.tx
            .try_send(Delivery::Reply(Response { id, body }))
            .map_err(|_closed| io::ErrorKind::BrokenPipe.into())
    }
}

impl Client {
    fn write_rows(
        &self,
        weak: &Weak<Watch>,
        rows: impl IntoIterator<Item = ResponseBody>,
    ) -> io::Result<()> {
        let Some(id) = weak.upgrade().map(|watch| watch.id) else {
            return Ok(());
        };
        for body in rows {
            if weak.strong_count() == 0 {
                break;
            }
            let reply = Response { id, body };
            let mut line = Vec::new();
            match write_message(&mut line, &reply) {
                Ok(()) => {
                    use std::io::Write;
                    let _writer = self.writer.lock().unwrap();
                    (&self.stream).write_all(&line)?;
                    continue;
                }
                Err(error) if error.kind() == io::ErrorKind::InvalidData => (),
                Err(error) => return Err(error),
            }
            let (position, text, complete) = match reply.body {
                ResponseBody::Item { position, item } => {
                    (position, serde_json::to_string(&item)?, None)
                }
                ResponseBody::Append {
                    position,
                    text,
                    complete,
                } => (position, text, Some(complete)),
                _ => return Err(io::Error::other("oversized session summary")),
            };
            let mut rest = text.as_str();
            while !rest.is_empty() && weak.strong_count() != 0 {
                // JSON escapes grow by at most 6x. Leave room for the envelope and LF.
                let n = rest.floor_char_boundary((MAX_LINE - 256) / 6);
                let (part, tail) = rest.split_at(n);
                let body = match complete {
                    Some(done) => ResponseBody::Append {
                        position,
                        text: part.into(),
                        complete: done && tail.is_empty(),
                    },
                    None => ResponseBody::ItemPart {
                        position,
                        json: part.into(),
                        last: tail.is_empty(),
                    },
                };
                self.send(id, body)?;
                rest = tail;
            }
        }
        Ok(())
    }
}
