//! The watch alone owns membership and status. Commands and subscriptions
//! share its connection but can reply in either order relative to the watch.

use std::collections::HashMap;
use std::io;

use ur_protocol::{HolderInfo, HolderStatus, Request, RequestBody, Response, ResponseBody};

use super::tail::Tail;

pub(super) const WATCH: u64 = 1;

pub(super) fn watch_holders() -> Request {
    Request {
        id: WATCH,
        body: RequestBody::WatchHolders,
    }
}

pub(super) struct Row {
    pub info: HolderInfo,
    pub tail: Tail,
}

impl Row {
    pub fn running(&self) -> bool {
        self.info.status == HolderStatus::Running
    }

    pub fn finished(&self) -> bool {
        !self.running() && self.tail.received() == self.info.stored
    }
}

// Within a snapshot rows are append-only, so routes can use row indices.
pub(super) struct Watch {
    next: u64,
    outputs: HashMap<u64, usize>,
    starting: Option<u64>,
    stops: HashMap<u64, Stop>,
}

struct Stop {
    ix: usize,
    acknowledged: bool,
}

pub(super) enum Update {
    Unchanged,
    Changed,
    Added(Request),
    Rejected(String),
}

impl Watch {
    pub fn snapshot(rows: &mut Vec<Row>, holders: Vec<HolderInfo>) -> (Self, Vec<Request>) {
        let mut tails: HashMap<_, _> = rows.drain(..).map(|row| (row.info.id, row.tail)).collect();
        let mut watch = Self {
            next: WATCH + 1,
            outputs: HashMap::new(),
            starting: None,
            stops: HashMap::new(),
        };
        let mut subscriptions = Vec::with_capacity(holders.len());
        for info in holders {
            let tail = tails.remove(&info.id).unwrap_or_default();
            let row = Row { info, tail };
            subscriptions.push(watch.subscribe(rows.len(), &row));
            rows.push(row);
        }
        (watch, subscriptions)
    }

    fn request(&mut self, body: RequestBody) -> Request {
        let id = self.next;
        self.next += 1;
        Request { id, body }
    }

    fn subscribe(&mut self, ix: usize, row: &Row) -> Request {
        let request = self.request(RequestBody::Subscribe {
            holder: row.info.id.clone(),
            offset: row.tail.resume_offset(),
        });
        self.outputs.insert(request.id, ix);
        request
    }

    pub fn is_starting(&self) -> bool {
        self.starting.is_some()
    }

    pub fn is_stopping(&self, ix: usize) -> bool {
        self.stops.values().any(|stop| stop.ix == ix)
    }

    pub fn has_pending_commands(&self) -> bool {
        self.is_starting() || !self.stops.is_empty()
    }

    pub fn start(&mut self) -> Option<Request> {
        if self.is_starting() {
            return None;
        }
        let request = self.request(RequestBody::StartHolder { args: Vec::new() });
        self.starting = Some(request.id);
        Some(request)
    }

    pub fn stop(&mut self, rows: &[Row], holder: &str) -> Option<Request> {
        let ix = rows
            .iter()
            .position(|row| row.info.id == holder && row.running())?;
        if self.is_stopping(ix) {
            return None;
        }
        let request = self.request(RequestBody::StopHolder {
            holder: holder.to_owned(),
        });
        self.stops.insert(
            request.id,
            Stop {
                ix,
                acknowledged: false,
            },
        );
        Some(request)
    }

    pub fn receive(&mut self, rows: &mut Vec<Row>, reply: Response) -> io::Result<Update> {
        let Response { id, body } = reply;
        match body {
            ResponseBody::Holder { holder } if id == WATCH => {
                if let Some(ix) = rows.iter().position(|row| row.info.id == holder.id) {
                    rows[ix].info = holder;
                    // Keep the route for a late refusal, but never override the terminal status.
                    if !rows[ix].running() {
                        self.stops
                            .retain(|_, stop| stop.ix != ix || !stop.acknowledged);
                    }
                    return Ok(Update::Changed);
                }
                let row = Row {
                    info: holder,
                    tail: Tail::default(),
                };
                let request = self.subscribe(rows.len(), &row);
                rows.push(row);
                Ok(Update::Added(request))
            }
            ResponseBody::Output { offset, data } => {
                let ix = self
                    .outputs
                    .get(&id)
                    .ok_or_else(|| io::Error::other("unknown subscription"))?;
                let row = &mut rows[*ix];
                if row.tail.append(offset, &data)? || row.finished() {
                    Ok(Update::Changed)
                } else {
                    Ok(Update::Unchanged)
                }
            }
            ResponseBody::Started { .. } if self.starting == Some(id) => {
                self.starting = None;
                Ok(Update::Changed)
            }
            ResponseBody::Stopping => {
                let stop = self
                    .stops
                    .get_mut(&id)
                    .ok_or_else(|| io::Error::other("unknown stop"))?;
                if rows[stop.ix].running() {
                    stop.acknowledged = true;
                } else {
                    self.stops.remove(&id);
                }
                Ok(Update::Unchanged)
            }
            ResponseBody::Error { message } => {
                let action = if self.starting == Some(id) {
                    self.starting = None;
                    "start holder".to_owned()
                } else if let Some(stop) = self.stops.remove(&id) {
                    format!("stop holder {}", rows[stop.ix].info.id)
                } else {
                    return Err(io::Error::other(message));
                };
                Ok(Update::Rejected(format!("Couldn’t {action}: {message}")))
            }
            _ => Err(io::Error::other("unexpected response from urd")),
        }
    }
}

#[cfg(test)]
mod tests {
    use ur_protocol::{ChildExit, ExitRecord};

    use super::*;

    fn running(id: &str) -> HolderInfo {
        HolderInfo {
            id: id.into(),
            pid: 1,
            child: 2,
            build: "dev".into(),
            stored: 0,
            status: HolderStatus::Running,
        }
    }

    fn output(id: u64, offset: u64, data: &[u8]) -> Response {
        Response {
            id,
            body: ResponseBody::Output {
                offset,
                data: data.into(),
            },
        }
    }

    fn subscription(id: u64, holder: &str, offset: u64) -> Request {
        Request {
            id,
            body: RequestBody::Subscribe {
                holder: holder.into(),
                offset,
            },
        }
    }

    #[test]
    fn snapshot_subscribes_after_each_last_complete_line() {
        let mut rows = vec![];
        let (mut first, requests) =
            Watch::snapshot(&mut rows, vec![running("a"), running("b"), running("c")]);
        assert_eq!(
            requests,
            [
                subscription(2, "a", 0),
                subscription(3, "b", 0),
                subscription(4, "c", 0)
            ]
        );
        first
            .receive(&mut rows, output(2, 0, b"one\npart"))
            .unwrap();
        first.receive(&mut rows, output(3, 0, b"b\n")).unwrap();
        for row in &mut rows {
            row.tail.rewind();
        }
        let lost = HolderInfo {
            stored: 9,
            status: HolderStatus::Lost,
            ..running("a")
        };
        let (mut next, requests) = Watch::snapshot(
            &mut rows,
            vec![
                HolderInfo {
                    stored: 6,
                    ..running("b")
                },
                running("d"),
                lost,
            ],
        );
        assert_eq!(
            requests,
            [
                subscription(2, "b", 2),
                subscription(3, "d", 0),
                subscription(4, "a", 4)
            ]
        );
        assert_eq!(rows.len(), 3);
        assert!(!rows[2].finished());
        next.receive(&mut rows, output(4, 4, b"part\n")).unwrap();
        next.receive(&mut rows, output(2, 2, b"two\n")).unwrap();
        assert!(rows[2].finished());
        assert_eq!(rows[2].tail.lines().last().unwrap().text, "part");
        assert_eq!(rows[0].tail.lines().last().unwrap().text, "two");
        assert!(next.receive(&mut rows, output(4, 4, b"part\n")).is_err());
    }

    fn failure(id: u64) -> Response {
        Response {
            id,
            body: ResponseBody::Error {
                message: "denied".into(),
            },
        }
    }

    #[test]
    fn watch_alone_changes_rows_and_commands_are_not_replayed() {
        for ack_first in [true, false] {
            let mut rows = vec![];
            let (mut watch, _) = Watch::snapshot(&mut rows, vec![]);
            let start = watch.start().unwrap();
            assert_eq!(start.body, RequestBody::StartHolder { args: vec![] });
            assert!(watch.start().is_none());
            let started = Response {
                id: start.id,
                body: ResponseBody::Started {
                    holder: running("a"),
                },
            };
            if ack_first {
                watch.receive(&mut rows, started.clone()).unwrap();
                assert!(rows.is_empty());
            }
            let change = |holder| Response {
                id: WATCH,
                body: ResponseBody::Holder { holder },
            };
            let Update::Added(sub) = watch.receive(&mut rows, change(running("a"))).unwrap() else {
                panic!()
            };
            assert_eq!(sub, subscription(3, "a", 0));
            if !ack_first {
                watch.receive(&mut rows, started).unwrap();
            }
            assert!(!watch.is_starting());
            assert!(matches!(
                watch.receive(&mut rows, change(running("a"))).unwrap(),
                Update::Changed
            ));
            let deny = watch.stop(&rows, "a").unwrap();
            assert!(
                matches!(watch.receive(&mut rows, failure(deny.id)).unwrap(), Update::Rejected(text) if text.contains("stop holder a: denied"))
            );
            let stop = watch.stop(&rows, "a").unwrap();
            assert_eq!(stop.body, RequestBody::StopHolder { holder: "a".into() });
            assert!(watch.stop(&rows, "a").is_none());
            let stopping = Response {
                id: stop.id,
                body: ResponseBody::Stopping,
            };
            if ack_first {
                watch.receive(&mut rows, stopping.clone()).unwrap();
                assert!(rows[0].running() && watch.is_stopping(0));
            }
            let status = HolderStatus::Exited {
                exit: ExitRecord {
                    exit: ChildExit::Code(7),
                    end: 3,
                },
            };
            watch
                .receive(
                    &mut rows,
                    change(HolderInfo {
                        stored: 3,
                        status,
                        ..running("a")
                    }),
                )
                .unwrap();
            if !ack_first {
                watch.receive(&mut rows, stopping).unwrap();
            }
            assert!(!watch.is_stopping(0));
            assert!(watch.stop(&rows, "a").is_none());
            assert_eq!(rows[0].info.status, status);
            watch
                .receive(&mut rows, output(sub.id, 0, b"ok\n"))
                .unwrap();
            assert!(rows[0].finished());
            let deny = watch.start().unwrap();
            assert!(
                matches!(watch.receive(&mut rows, failure(deny.id)).unwrap(), Update::Rejected(text) if text.contains("start holder: denied"))
            );
            watch.start().unwrap();
            watch.receive(&mut rows, change(running("b"))).unwrap();
            watch.stop(&rows, "b").unwrap();
            let (mut renewed, requests) = Watch::snapshot(&mut rows, vec![running("b")]);
            assert_eq!(requests, [subscription(2, "b", 0)]);
            assert!(!renewed.has_pending_commands());
            renewed
                .receive(
                    &mut rows,
                    change(HolderInfo {
                        status: HolderStatus::Lost,
                        ..running("b")
                    }),
                )
                .unwrap();
            assert_eq!(rows[0].info.status, HolderStatus::Lost);
            assert!(renewed.receive(&mut rows, failure(2)).is_err());
        }
    }
}
