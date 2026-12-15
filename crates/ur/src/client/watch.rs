//! The watch alone owns membership and status. Commands share its connection
//! but can reply in either order relative to the watch.

use std::collections::HashMap;
use std::io;

use ur_protocol::{HolderInfo, HolderStatus, Request, RequestBody, Response, ResponseBody};

pub(super) const WATCH: u64 = 1;

pub(super) fn watch_holders() -> Request {
    Request {
        id: WATCH,
        body: RequestBody::WatchHolders,
    }
}

pub(super) fn running(row: &HolderInfo) -> bool {
    row.status == HolderStatus::Running
}

// Within a snapshot rows are append-only, so routes can use row indices.
pub(super) struct Watch {
    next: u64,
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
    Added,
    Rejected(String),
}

impl Watch {
    /// Replaces every row with the snapshot. Commands from the previous
    /// connection are forgotten, never sent again.
    pub fn snapshot(rows: &mut Vec<HolderInfo>, holders: Vec<HolderInfo>) -> Self {
        *rows = holders;
        Self {
            next: WATCH + 1,
            starting: None,
            stops: HashMap::new(),
        }
    }

    fn request(&mut self, body: RequestBody) -> Request {
        let id = self.next;
        self.next += 1;
        Request { id, body }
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

    pub fn stop(&mut self, rows: &[HolderInfo], holder: &str) -> Option<Request> {
        let ix = rows
            .iter()
            .position(|row| row.id == holder && running(row))?;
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

    pub fn receive(&mut self, rows: &mut Vec<HolderInfo>, reply: Response) -> io::Result<Update> {
        let Response { id, body } = reply;
        match body {
            ResponseBody::Holder { holder } if id == WATCH => {
                let Some(ix) = rows.iter().position(|row| row.id == holder.id) else {
                    rows.push(holder);
                    return Ok(Update::Added);
                };
                rows[ix] = holder;
                // Keep the route for a late refusal, but never override the terminal status.
                if !running(&rows[ix]) {
                    self.stops
                        .retain(|_, stop| stop.ix != ix || !stop.acknowledged);
                }
                Ok(Update::Changed)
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
                if running(&rows[stop.ix]) {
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
                    format!("stop holder {}", rows[stop.ix].id)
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

    fn holder(id: &str) -> HolderInfo {
        HolderInfo {
            id: id.into(),
            pid: 1,
            child: 2,
            build: "dev".into(),
            stored: 0,
            status: HolderStatus::Running,
        }
    }

    fn change(holder: HolderInfo) -> Response {
        Response {
            id: WATCH,
            body: ResponseBody::Holder { holder },
        }
    }

    fn failure(id: u64) -> Response {
        Response {
            id,
            body: ResponseBody::Error {
                message: "denied".into(),
            },
        }
    }

    fn ids(rows: &[HolderInfo]) -> Vec<&str> {
        rows.iter().map(|row| row.id.as_str()).collect()
    }

    #[test]
    fn a_snapshot_replaces_every_row() {
        let mut rows = vec![];
        let mut first = Watch::snapshot(&mut rows, vec![holder("a"), holder("b")]);
        first.receive(&mut rows, change(holder("c"))).unwrap();
        first.stop(&rows, "b").unwrap();
        assert_eq!(ids(&rows), ["a", "b", "c"]);
        let lost = HolderInfo {
            status: HolderStatus::Lost,
            ..holder("b")
        };
        let next = Watch::snapshot(&mut rows, vec![lost.clone(), holder("d")]);
        assert_eq!(rows, [lost, holder("d")]);
        assert!(!next.has_pending_commands());
    }

    #[test]
    fn watch_alone_changes_rows_and_commands_are_not_replayed() {
        for ack_first in [true, false] {
            let mut rows = vec![];
            let mut watch = Watch::snapshot(&mut rows, vec![]);
            let start = watch.start().unwrap();
            assert_eq!(start.body, RequestBody::StartHolder { args: vec![] });
            assert!(watch.start().is_none());
            let started = Response {
                id: start.id,
                body: ResponseBody::Started {
                    holder: holder("a"),
                },
            };
            if ack_first {
                watch.receive(&mut rows, started.clone()).unwrap();
                assert_eq!(ids(&rows), Vec::<&str>::new());
            }
            assert!(matches!(
                watch.receive(&mut rows, change(holder("a"))).unwrap(),
                Update::Added
            ));
            if !ack_first {
                watch.receive(&mut rows, started).unwrap();
            }
            assert!(!watch.is_starting());
            assert!(matches!(
                watch.receive(&mut rows, change(holder("a"))).unwrap(),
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
                assert!(running(&rows[0]) && watch.is_stopping(0));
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
                        ..holder("a")
                    }),
                )
                .unwrap();
            if !ack_first {
                watch.receive(&mut rows, stopping).unwrap();
            }
            assert!(!watch.is_stopping(0));
            assert!(watch.stop(&rows, "a").is_none());
            assert_eq!(rows[0].status, status);
            let deny = watch.start().unwrap();
            assert!(
                matches!(watch.receive(&mut rows, failure(deny.id)).unwrap(), Update::Rejected(text) if text.contains("start holder: denied"))
            );
            watch.start().unwrap();
            watch.receive(&mut rows, change(holder("b"))).unwrap();
            watch.stop(&rows, "b").unwrap();
            let mut renewed = Watch::snapshot(&mut rows, vec![holder("b")]);
            assert!(!renewed.has_pending_commands());
            renewed
                .receive(
                    &mut rows,
                    change(HolderInfo {
                        status: HolderStatus::Lost,
                        ..holder("b")
                    }),
                )
                .unwrap();
            assert_eq!(rows[0].status, HolderStatus::Lost);
            assert!(renewed.receive(&mut rows, failure(2)).is_err());
        }
    }
}
