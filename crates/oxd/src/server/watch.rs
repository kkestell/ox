use std::io;
use std::net::Shutdown;
use std::sync::mpsc::{self, SyncSender};
use std::sync::{Arc, Mutex, Weak};
use std::thread;

use ox_protocol::{Response, ResponseBody, Span};

use super::{Client, refusal};

/// A connection's session list, open conversation, the earlier items it is reading and the
/// repositories. All go through one queue, so the client gets their snapshots and changes in the
/// order they were made, each snapshot uninterrupted.
pub(super) struct Streams {
    tx: SyncSender<Delivery>,
    sessions: Option<Arc<Watch>>,
    conversation: Option<Arc<Watch>>,
    earlier: Option<Arc<Watch>>,
    repositories: Option<Arc<Watch>>,
}

/// What a client asks to be sent as a stream.
#[derive(Clone, Copy)]
pub(super) enum Subject {
    Sessions,
    Conversation(i64, Span),
    Repositories,
}

// Queued snapshot markers don't keep superseded conversations alive.
enum Delivery {
    Snapshot(Weak<Watch>),
    Changes(Weak<Watch>, Arc<[ResponseBody]>),
    Reply(Box<Response>),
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
            earlier: None,
            repositories: None,
        })
    }

    pub fn subscribe(&mut self, client: &Arc<Client>, id: u64, subject: Subject) -> io::Result<()> {
        let watch = Arc::new(Watch {
            id,
            client: Arc::clone(client),
            tx: self.tx.clone(),
            snapshot: Mutex::default(),
        });
        let sessions = &client.sessions;
        match subject {
            Subject::Sessions => {
                self.sessions = None;
                sessions.watch(&watch);
                self.sessions = Some(watch);
            }
            Subject::Repositories => {
                self.repositories = None;
                sessions.repositories().watch(&watch);
                self.repositories = Some(watch);
            }
            Subject::Conversation(session, span) => {
                self.earlier = None;
                if let Span::Newest(_) = span {
                    self.conversation = None;
                }
                if let Err(error) = sessions.open_conversation(session, span, &watch) {
                    return Replies::new(client, Some(self)).send(id, refusal(&error));
                }
                match span {
                    Span::Newest(_) => self.conversation = Some(watch),
                    Span::Earlier { .. } => self.earlier = Some(watch),
                }
            }
        }
        Ok(())
    }
}

/// The way to answer a connection's requests, in order with its streams if it has any.
pub(super) struct Replies {
    client: Arc<Client>,
    streams: Option<SyncSender<Delivery>>,
}

impl Replies {
    pub fn new(client: &Arc<Client>, streams: Option<&Streams>) -> Self {
        Self {
            client: Arc::clone(client),
            streams: streams.map(|streams| streams.tx.clone()),
        }
    }

    pub fn send(&self, id: u64, body: ResponseBody) -> io::Result<()> {
        let Some(tx) = &self.streams else {
            return self.client.send(id, body);
        };
        let sent = tx.try_send(Delivery::Reply(Box::new(Response { id, body })));
        if sent.is_err() {
            let _ = self.client.stream.shutdown(Shutdown::Both);
        }
        sent.map_err(|_closed| io::ErrorKind::BrokenPipe.into())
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
            self.send(id, body)?;
        }
        Ok(())
    }
}
