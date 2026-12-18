//! One blocking reader and writer per connection. Neither holds up GPUI's
//! executor. The foreground owns the sole link and the bounded reply receiver.

use std::io::{self, BufReader};
use std::net::Shutdown;
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::sync::{Arc, mpsc};
use std::thread;

use ur_protocol::{
    Connection, Request, Response, ResponseBody, Welcome, read_message, write_message,
};

use crate::BUILD_ID;

const QUEUE: usize = 16;
type Handoff = async_channel::Sender<io::Result<Connected>>;

pub(super) struct Connected {
    pub welcome: Welcome,
    pub link: Link,
    pub replies: async_channel::Receiver<io::Result<Response>>,
}

pub(super) struct Link {
    requests: mpsc::Sender<Request>,
    socket: Arc<UnixStream>,
}

impl Link {
    pub fn send(&self, request: Request) -> io::Result<()> {
        self.requests.send(request).map_err(io::Error::other)
    }
}

impl Drop for Link {
    fn drop(&mut self) {
        let _ = self.socket.shutdown(Shutdown::Both);
    }
}

pub(super) async fn connect(socket: PathBuf) -> io::Result<Connected> {
    let (ready, result) = async_channel::bounded(1);
    thread::Builder::new().spawn(move || {
        let setup = Connection::connect(socket, "ur", BUILD_ID).and_then(|connection| {
            let welcome = connection.urd().clone();
            let (reader, writer) = connection.into_split()?;
            Ok((welcome, reader, writer))
        });
        match setup {
            Ok((welcome, reader, writer)) => serve(ready, welcome, reader, writer),
            Err(error) => {
                let _ = ready.send_blocking(Err(error));
            }
        }
    })?;
    result.recv().await.map_err(io::Error::other)?
}

fn serve(ready: Handoff, welcome: Welcome, mut reader: BufReader<UnixStream>, writer: UnixStream) {
    let socket = Arc::new(writer);
    let (requests, outgoing) = mpsc::channel();
    let link = Link {
        requests,
        socket: Arc::clone(&socket),
    };
    let writer = thread::Builder::new().spawn(move || {
        for request in outgoing {
            if write_message(socket.as_ref(), &request).is_err() {
                break;
            }
        }
        let _ = socket.shutdown(Shutdown::Both);
    });
    let writer = match writer {
        Ok(writer) => writer,
        Err(error) => {
            let _ = ready.send_blocking(Err(error));
            return;
        }
    };
    let (incoming, replies) = async_channel::bounded(QUEUE);
    let connected = Connected {
        welcome,
        link,
        replies,
    };
    let delivered = ready.send_blocking(Ok(connected)).is_ok();
    drop(ready);
    if delivered {
        let mut fragment = None;
        while let Some(reply) = read_message::<Response>(&mut reader).transpose() {
            let reply = match reply {
                Ok(Response {
                    id,
                    body:
                        ResponseBody::ItemPart {
                            position,
                            json,
                            last,
                        },
                }) => {
                    let (key, mut bytes) =
                        fragment.take().unwrap_or(((id, position), String::new()));
                    if key != (id, position) {
                        bytes.clear();
                    }
                    bytes.push_str(&json);
                    if !last {
                        fragment = Some(((id, position), bytes));
                        continue;
                    }
                    serde_json::from_str(&bytes)
                        .map(|item| Response {
                            id,
                            body: ResponseBody::Item { position, item },
                        })
                        .map_err(io::Error::other)
                }
                other => {
                    fragment = None;
                    other
                }
            };
            let failed = reply.is_err();
            if incoming.send_blocking(reply).is_err() || failed {
                break;
            }
        }
    }
    let _ = reader.get_ref().shutdown(Shutdown::Both);
    // EOF must reach the foreground before joining an idle writer: only
    // the foreground can drop the command sender that wakes it.
    drop(incoming);
    let _ = writer.join();
}

#[cfg(test)]
mod tests {
    use std::io::Read;

    use ur_protocol::{PROTOCOL, RequestBody};

    use super::*;
    use crate::client::tests::common::{HANG, until};

    fn connected() -> (UnixStream, thread::JoinHandle<()>, Connected) {
        let (stream, peer) = UnixStream::pair().unwrap();
        peer.set_read_timeout(Some(HANG)).unwrap();
        let (ready, result) = async_channel::bounded(1);
        let worker = thread::spawn(move || {
            let welcome = Welcome {
                protocol: PROTOCOL,
                pid: 1,
                build: "dev".into(),
            };
            let writer = stream.try_clone().unwrap();
            serve(ready, welcome, BufReader::new(stream), writer);
        });
        until("connection handoff", || (!result.is_empty()).then_some(()));
        (peer, worker, result.try_recv().unwrap().unwrap())
    }

    #[test]
    fn dropping_the_link_wakes_a_blocked_writer() {
        let (mut peer, worker, Connected { link, replies, .. }) = connected();
        let text = "a".repeat(1 << 19);
        link.send(Request {
            id: 1,
            body: RequestBody::Send { session: 1, text },
        })
        .unwrap();
        // The rest of the line is far larger than the socket's buffers.
        peer.read_exact(&mut [0]).expect("test hung awaiting write");
        drop(link);
        until("blocked writer shutdown", || {
            worker.is_finished().then_some(())
        });
        worker.join().unwrap();
        drop(replies);
    }

    #[test]
    fn dropping_the_link_wakes_a_silent_reader() {
        for full in [false, true] {
            let (mut peer, worker, Connected { link, replies, .. }) = connected();
            if full {
                let response = Response {
                    id: 1,
                    body: ResponseBody::Accepted,
                };
                for _ in 0..=QUEUE {
                    write_message(&peer, &response).unwrap();
                }
                until("full reply queue", || replies.is_full().then_some(()));
                drop(replies);
            }
            drop(link);
            assert_eq!(peer.read(&mut [0]).expect("test hung waiting for EOF"), 0);
            until("reader and writer shutdown", || {
                worker.is_finished().then_some(())
            });
            worker.join().unwrap();
        }
    }
}
