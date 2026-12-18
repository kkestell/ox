//! Wait on control notifications, not on reads of a growing regular file.

use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::ExitRecord;
use crate::holder::{lock_held, read_exit};
use crate::layout::{self, CONTROL, LOCK, invalid, segment};
use crate::serve::{readable, wait};

/// How often to check the holder lock until the first control notification.
const ATTACH_POLL: Duration = Duration::from_millis(100);

#[derive(Debug)]
struct Cursor {
    position: u64,
    end: u64,
    source: Source,
    partial: Vec<u8>,
}

#[derive(Debug)]
enum Source {
    Attaching,
    Live,
    Final,
}

#[derive(Debug, PartialEq, Eq)]
enum Wait {
    Notification(Option<Duration>),
    ProbeLock,
    Finish,
    Available,
    Eof,
}

enum Notice<'a> {
    Expired,
    Received(io::Result<&'a [u8]>),
}

#[derive(Debug, PartialEq, Eq)]
enum FromSegment {
    Current,
    At { start: u64, skip: u64 },
}

#[derive(Debug, PartialEq, Eq)]
struct ReadAt {
    from: FromSegment,
    limit: usize,
}

#[derive(Debug, PartialEq, Eq)]
enum ReadResult {
    Return(usize),
    Switch(ReadAt),
}

impl Cursor {
    fn new(position: u64, starts: &[u64]) -> io::Result<Self> {
        if starts.first().is_none_or(|&start| position < start) {
            return Err(io::ErrorKind::NotFound.into());
        }
        Ok(Self {
            position,
            end: 0,
            source: Source::Attaching,
            partial: Vec::new(),
        })
    }

    fn connected(&self, result: io::Result<()>) -> io::Result<Wait> {
        match result {
            Ok(()) => Ok(self.demand()),
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::ConnectionRefused
                        | io::ErrorKind::NotFound
                        | io::ErrorKind::ConnectionReset
                ) =>
            {
                Ok(Wait::Finish)
            }
            Err(e) => Err(e),
        }
    }

    fn demand(&self) -> Wait {
        if self.position < self.end {
            return Wait::Available;
        }
        match self.source {
            // On macOS a connect racing listener close can succeed without ever
            // delivering EOF. Keep checking the lock until a complete notification.
            Source::Attaching => Wait::Notification(Some(ATTACH_POLL)),
            Source::Live => Wait::Notification(None),
            Source::Final => Wait::Eof,
        }
    }

    fn notification(&mut self, notice: Notice<'_>) -> io::Result<(usize, Wait)> {
        let bytes = match notice {
            Notice::Expired => return Ok((0, Wait::ProbeLock)),
            Notice::Received(Ok([])) => return Ok((0, Wait::Finish)),
            Notice::Received(Err(e)) if e.kind() == io::ErrorKind::ConnectionReset => {
                return Ok((0, Wait::Finish));
            }
            Notice::Received(result) => result?,
        };
        let Some(lf) = bytes.iter().position(|&b| b == b'\n') else {
            self.partial.extend_from_slice(bytes);
            return Ok((bytes.len(), self.demand()));
        };
        self.partial.extend_from_slice(&bytes[..lf]);
        self.end = str::from_utf8(&self.partial)
            .ok()
            .and_then(|s| s.parse().ok())
            .ok_or_else(invalid)?;
        self.partial.clear();
        self.source = Source::Live;
        Ok((lf + 1, self.demand()))
    }

    fn probed(&self, held: bool) -> Wait {
        if held { self.demand() } else { Wait::Finish }
    }

    fn finished(&mut self, start: u64, len: u64, exit: Option<ExitRecord>) -> io::Result<()> {
        let end = start.checked_add(len).ok_or_else(invalid)?;
        if exit.is_some_and(|record| record.end != end) {
            return Err(invalid());
        }
        self.end = end;
        self.source = Source::Final;
        self.partial.clear();
        Ok(())
    }

    fn read_at(&self, first: Option<&[u64]>, capacity: usize) -> io::Result<ReadAt> {
        let from = if let Some(starts) = first {
            let start = starts
                .iter()
                .copied()
                .rfind(|&n| n <= self.position)
                .ok_or(io::ErrorKind::NotFound)?;
            FromSegment::At {
                start,
                skip: self.position - start,
            }
        } else {
            FromSegment::Current
        };
        let limit = capacity.min(usize::try_from(self.end - self.position).unwrap_or(usize::MAX));
        Ok(ReadAt { from, limit })
    }

    fn read_result(&mut self, n: usize, limit: usize, switched: bool) -> io::Result<ReadResult> {
        if n > 0 {
            self.position += n as u64;
            return Ok(ReadResult::Return(n));
        }
        if switched {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        Ok(ReadResult::Switch(ReadAt {
            from: FromSegment::At {
                start: self.position,
                skip: 0,
            },
            limit,
        }))
    }
}

/// Reads a holder's output from an offset, waiting for more until the holder ends.
///
/// After EOF, [`crate::Holder::status`] distinguishes normal exit from a lost holder.
#[derive(Debug)]
pub struct Follower {
    dir: PathBuf,
    ctl: Option<BufReader<UnixStream>>,
    cursor: Cursor,
    segment: Option<File>,
}

impl Follower {
    pub(crate) fn open(dir: &Path, position: u64) -> io::Result<Self> {
        let mut follower = Self {
            dir: dir.to_owned(),
            ctl: None,
            cursor: Cursor::new(position, &layout::segments(dir)?)?,
            segment: None,
        };
        let result = UnixStream::connect(dir.join(CONTROL))
            .map(|stream| follower.ctl = Some(BufReader::new(stream)));
        if follower.cursor.connected(result)? == Wait::Finish {
            follower.finish()?;
        }
        Ok(follower)
    }

    /// Offset of the next byte `read` returns.
    #[must_use]
    pub fn position(&self) -> u64 {
        self.cursor.position
    }

    fn finish(&mut self) -> io::Result<()> {
        let lock = File::open(self.dir.join(LOCK))?;
        lock.lock_shared()?;
        let start = *layout::segments(&self.dir)?.last().ok_or_else(invalid)?;
        let len = fs::metadata(self.dir.join(segment(start)))?.len();
        self.cursor.finished(start, len, read_exit(&self.dir)?)?;
        self.ctl = None;
        Ok(())
    }
}

impl Read for Follower {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        let mut demand = self.cursor.demand();
        loop {
            demand = match demand {
                Wait::Eof => return Ok(0),
                Wait::Available => break,
                Wait::Finish => {
                    self.finish()?;
                    self.cursor.demand()
                }
                Wait::ProbeLock => self.cursor.probed(lock_held(&self.dir)?),
                Wait::Notification(timeout) => {
                    let ctl = self.ctl.as_mut().expect("connected for notifications");
                    let mut fd = [readable(ctl.get_ref())];
                    let notice = if let Some(delay) = timeout
                        && ctl.buffer().is_empty()
                    {
                        wait(&mut fd, Some(Instant::now() + delay))?;
                        if fd[0].revents == 0 {
                            Notice::Expired
                        } else {
                            Notice::Received(ctl.fill_buf())
                        }
                    } else {
                        Notice::Received(ctl.fill_buf())
                    };
                    let (used, next) = self.cursor.notification(notice)?;
                    ctl.consume(used);
                    next
                }
            };
        }
        // An offset ahead of the live end may belong to a segment not created until now.
        let first = self
            .segment
            .is_none()
            .then(|| layout::segments(&self.dir))
            .transpose()?;
        let mut read = self.cursor.read_at(first.as_deref(), buf.len())?;
        let mut switched = false;
        loop {
            if let FromSegment::At { start, skip } = read.from {
                let mut file = File::open(self.dir.join(segment(start)))?;
                file.seek(SeekFrom::Start(skip))?;
                self.segment = Some(file);
            }
            let file = self.segment.as_mut().expect("opened first segment");
            let n = file.read(&mut buf[..read.limit])?;
            match self.cursor.read_result(n, read.limit, switched)? {
                ReadResult::Return(n) => return Ok(n),
                ReadResult::Switch(next) => {
                    switched = true;
                    read = next;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use FromSegment::{At, Current};
    use Notice::{Expired, Received};
    use ReadResult::{Return, Switch};
    use Wait::*;
    use io::ErrorKind::*;

    const ATTACH: Wait = Notification(Some(Duration::from_millis(100)));

    #[test]
    fn lock_release_finishes_a_follower_without_a_first_notification_or_eof() {
        let mut cursor = Cursor::new(1, &[0]).unwrap();
        assert_eq!(cursor.connected(Ok(())).unwrap(), ATTACH);
        assert_eq!(cursor.notification(Expired).unwrap(), (0, ProbeLock));
        assert_eq!(cursor.probed(true), ATTACH);
        assert_eq!(cursor.notification(Expired).unwrap(), (0, ProbeLock));
        assert_eq!(cursor.probed(false), Finish);
        cursor.finished(0, 3, None).unwrap();
        assert_eq!(cursor.demand(), Available);
        assert_eq!(
            cursor.read_at(Some(&[0]), 3).unwrap(),
            ReadAt {
                from: At { start: 0, skip: 1 },
                limit: 2
            }
        );
        assert_eq!(cursor.read_result(2, 2, false).unwrap(), Return(2));
        assert_eq!(cursor.position, 3);
        assert_eq!(cursor.demand(), Eof);
    }

    #[test]
    fn waiting_follower_reads_nothing() {
        let mut cursor = Cursor::new(0, &[0]).unwrap();
        assert_eq!(cursor.demand(), ATTACH);
        assert_eq!(
            cursor.notification(Received(Ok(b"0\n"))).unwrap(),
            (2, Notification(None))
        );
        assert_eq!(cursor.demand(), Notification(None));
        assert_eq!(
            cursor.notification(Received(Ok(b"3\n4\n"))).unwrap(),
            (2, Available)
        );
        assert_eq!(
            cursor.read_at(Some(&[0]), 8).unwrap(),
            ReadAt {
                from: At { start: 0, skip: 0 },
                limit: 3
            }
        );
        assert_eq!(
            cursor.read_result(b"abc".len(), 3, false).unwrap(),
            Return(3)
        );
        assert_eq!(cursor.position, 3);
        assert_eq!(cursor.demand(), Notification(None));
        assert_eq!(
            cursor.notification(Received(Ok(b"4\n"))).unwrap(),
            (2, Available)
        );
        assert_eq!(
            cursor.read_at(None, 8).unwrap(),
            ReadAt {
                from: Current,
                limit: 1
            }
        );
        assert_eq!(cursor.read_result(1, 1, false).unwrap(), Return(1));
        assert_eq!(cursor.position, 4);
        assert_eq!(cursor.demand(), Notification(None));
    }

    #[test]
    fn a_fragment_is_not_a_notification() {
        let mut cursor = Cursor::new(0, &[0]).unwrap();
        assert_eq!(
            cursor.notification(Received(Ok(b"1"))).unwrap(),
            (1, ATTACH)
        );
        assert_eq!(cursor.notification(Expired).unwrap(), (0, ProbeLock));
        assert_eq!(cursor.probed(true), ATTACH);
        assert_eq!(
            cursor.notification(Received(Ok(b"2\n"))).unwrap(),
            (2, Available)
        );
        assert_eq!(cursor.end, 12);
        let mut cursor = Cursor::new(0, &[0]).unwrap();
        assert_eq!(
            cursor.notification(Received(Ok(b"1"))).unwrap(),
            (1, ATTACH)
        );
        assert_eq!(cursor.notification(Received(Ok(b""))).unwrap(), (0, Finish));
        cursor.finished(0, 0, None).unwrap();
        assert_eq!(cursor.demand(), Eof);
        for malformed in [b"abc\n".as_slice(), b"\xff\n", b"\n"] {
            let mut cursor = Cursor::new(0, &[0]).unwrap();
            assert_eq!(
                cursor
                    .notification(Received(Ok(malformed)))
                    .unwrap_err()
                    .kind(),
                InvalidData
            );
        }
    }

    #[test]
    fn final_length_comes_from_the_spool() {
        let mut cursor = Cursor::new(10, &[0]).unwrap();
        for error in [ConnectionRefused, NotFound, ConnectionReset] {
            assert_eq!(cursor.connected(Err(error.into())).unwrap(), Finish);
        }
        assert_eq!(
            cursor
                .connected(Err(PermissionDenied.into()))
                .unwrap_err()
                .kind(),
            PermissionDenied
        );
        assert_eq!(
            cursor
                .notification(Received(Err(ConnectionReset.into())))
                .unwrap(),
            (0, Finish)
        );
        assert_eq!(
            cursor
                .notification(Received(Err(BrokenPipe.into())))
                .unwrap_err()
                .kind(),
            BrokenPipe
        );
        let exit = Some(ExitRecord {
            exit: crate::ChildExit::Code(0),
            end: 9,
            input_failed: false,
        });
        assert_eq!(cursor.finished(7, 1, exit).unwrap_err().kind(), InvalidData);
        assert_eq!(
            cursor.finished(u64::MAX, 1, None).unwrap_err().kind(),
            InvalidData
        );
        cursor.finished(7, 2, exit).unwrap();
        assert_eq!(cursor.demand(), Eof);
    }

    #[test]
    fn one_notification_crosses_a_boundary() {
        let mut cursor = Cursor::new(3, &[0]).unwrap();
        assert_eq!(
            cursor.notification(Received(Ok(b"7\n"))).unwrap(),
            (2, Available)
        );
        assert_eq!(
            cursor.read_at(Some(&[0]), 16).unwrap(),
            ReadAt {
                from: At { start: 0, skip: 3 },
                limit: 4
            }
        );
        assert_eq!(
            cursor.read_result(b"k 1\n".len(), 4, false).unwrap(),
            Return(4)
        );
        assert_eq!(cursor.demand(), Notification(None));
        assert_eq!(
            cursor.notification(Received(Ok(b"14\n"))).unwrap(),
            (3, Available)
        );
        assert_eq!(
            cursor.read_at(None, 16).unwrap(),
            ReadAt {
                from: Current,
                limit: 7
            }
        );
        assert_eq!(
            cursor.read_result(0, 7, false).unwrap(),
            Switch(ReadAt {
                from: At { start: 7, skip: 0 },
                limit: 7
            })
        );
        assert_eq!(cursor.position, 7);
        assert_eq!(
            cursor.read_result(0, 7, true).unwrap_err().kind(),
            UnexpectedEof
        );
        assert_eq!(
            cursor.read_result(b"echo a\n".len(), 7, true).unwrap(),
            Return(7)
        );
        assert_eq!(cursor.position, 14);
        assert_eq!(cursor.demand(), Notification(None));
    }

    #[test]
    fn retained_offsets_and_a_detached_reader() {
        let starts = [32, 48, 64];
        assert_eq!(Cursor::new(31, &starts).unwrap_err().kind(), NotFound);
        assert_eq!(Cursor::new(0, &[]).unwrap_err().kind(), NotFound);
        for (position, start, skip) in [(40, 32, 8), (64, 64, 0)] {
            let mut cursor = Cursor::new(position, &[32]).unwrap();
            assert_eq!(
                cursor.notification(Received(Ok(b"33\n"))).unwrap(),
                (3, Notification(None))
            );
            assert_eq!(
                cursor.notification(Received(Ok(b"70\n"))).unwrap(),
                (3, Available)
            );
            assert_eq!(
                cursor.read_at(Some(&starts), 2).unwrap(),
                ReadAt {
                    from: At { start, skip },
                    limit: 2
                }
            );
        }
        let mut cursor = Cursor::new(7, &[0]).unwrap();
        assert_eq!(
            cursor.notification(Received(Ok(b"47\n"))).unwrap(),
            (3, Available)
        );
        assert_eq!(
            cursor.read_at(Some(&[0, 16, 32]), 64).unwrap(),
            ReadAt {
                from: At { start: 0, skip: 7 },
                limit: 40
            }
        );
        assert_eq!(cursor.read_result(9, 40, false).unwrap(), Return(9));
        for (start, limit, n) in [(16, 31, 16), (32, 15, 15)] {
            assert_eq!(cursor.demand(), Available);
            assert_eq!(
                cursor.read_at(None, 64).unwrap(),
                ReadAt {
                    from: Current,
                    limit
                }
            );
            assert_eq!(
                cursor.read_result(0, limit, false).unwrap(),
                Switch(ReadAt {
                    from: At { start, skip: 0 },
                    limit
                })
            );
            assert_eq!(cursor.read_result(n, limit, true).unwrap(), Return(n));
        }
        assert_eq!(
            cursor.position,
            7 + b"echo written while nobody was following\n".len() as u64
        );
        assert_eq!(cursor.demand(), Notification(None));
    }
}
