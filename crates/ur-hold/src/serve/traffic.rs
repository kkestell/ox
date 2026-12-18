//! Bounded byte transfers for the spool, writer and control connections.

use std::io::ErrorKind;

use crate::layout::{STDERR_LIMIT, STOP};

const INPUT_BUFFER: usize = 64 * 1024;
pub(super) const INPUT_READ: usize = 8192;
const COMMAND_LIMIT: usize = 16;

pub(super) struct Output {
    size: u64,
    pub(super) end: u64,
    pub(super) tail: Vec<u8>,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Append<'a> {
    pub(super) create: Option<u64>,
    pub(super) bytes: &'a [u8],
}

impl Output {
    pub(super) fn new(size: u64) -> Self {
        Self {
            size,
            end: 0,
            tail: Vec::new(),
        }
    }

    pub(super) fn append<'a>(&self, bytes: &'a [u8]) -> Option<Append<'a>> {
        if bytes.is_empty() {
            return None;
        }
        let used = self.end % self.size;
        let room = usize::try_from(self.size - used).unwrap_or(usize::MAX);
        Some(Append {
            create: (used == 0 && self.end != 0).then_some(self.end),
            bytes: &bytes[..bytes.len().min(room)],
        })
    }

    pub(super) fn appended(&mut self, n: usize) {
        self.end += n as u64;
    }

    pub(super) fn stderr(&mut self, bytes: &[u8]) {
        let take = bytes.len().min(STDERR_LIMIT);
        self.tail
            .drain(..(self.tail.len() + take).saturating_sub(STDERR_LIMIT));
        self.tail.extend_from_slice(&bytes[bytes.len() - take..]);
    }
}

pub(super) struct Input {
    pub(super) pending: Vec<u8>,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Source {
    Listener,
    Writer,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Interests {
    pub(super) write_stdin: bool,
    pub(super) read: Option<Source>,
}

#[derive(Clone, Copy)]
pub(super) enum Pump<'a> {
    Begin,
    Written(Result<usize, ErrorKind>),
    Accepted,
    Read(Result<&'a [u8], ErrorKind>),
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Forward {
    Write,
    Accept,
    Read(usize),
    DropWriter,
    Yield,
    Failed,
}

impl Input {
    pub(super) fn new() -> Self {
        Self {
            pending: Vec::with_capacity(INPUT_BUFFER),
        }
    }

    pub(super) fn interests(&self, connected: bool) -> Interests {
        Interests {
            write_stdin: !self.pending.is_empty(),
            read: if connected {
                (self.pending.len() < INPUT_BUFFER).then_some(Source::Writer)
            } else {
                Some(Source::Listener)
            },
        }
    }

    pub(super) fn step(&mut self, connected: bool, event: Pump<'_>) -> Forward {
        match event {
            Pump::Begin if !self.pending.is_empty() => return Forward::Write,
            Pump::Written(Err(ErrorKind::Interrupted)) => return Forward::Write,
            Pump::Written(Err(ErrorKind::WouldBlock)) => (),
            Pump::Written(Ok(0) | Err(_)) => return Forward::Failed,
            Pump::Written(Ok(n)) => {
                self.pending.drain(..n);
                if !self.pending.is_empty() {
                    return Forward::Write;
                }
            }
            Pump::Accepted if !connected => return Forward::Yield,
            Pump::Begin | Pump::Accepted => (),
            Pump::Read(Err(ErrorKind::WouldBlock)) => return Forward::Yield,
            Pump::Read(Ok([]) | Err(_)) => return Forward::DropWriter,
            Pump::Read(Ok(bytes)) => self.pending.extend_from_slice(bytes),
        }
        match self.interests(connected).read {
            Some(Source::Listener) => Forward::Accept,
            Some(Source::Writer) => {
                Forward::Read(INPUT_READ.min(INPUT_BUFFER - self.pending.len()))
            }
            None => Forward::Yield,
        }
    }
}

#[derive(Default)]
pub(super) struct Watcher {
    sent: Option<u64>,
    pub(super) unsent: Vec<u8>,
    command: Vec<u8>,
}

#[derive(Clone, Copy)]
pub(super) enum Exchange<'a> {
    Read(Result<&'a [u8], ErrorKind>),
    Written(Result<usize, ErrorKind>),
    LastRead(Result<&'a [u8], ErrorKind>),
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Notify {
    Write,
    LastRead,
    Keep,
    Drop,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Reply {
    pub(super) stop: bool,
    pub(super) next: Notify,
}

impl Watcher {
    pub(super) fn wants_write(&self) -> bool {
        !self.unsent.is_empty()
    }

    pub(super) fn step(&mut self, end: u64, event: Exchange<'_>) -> Reply {
        let mut reply = Reply {
            stop: false,
            next: Notify::Drop,
        };
        match event {
            Exchange::Read(result) | Exchange::LastRead(result) => {
                let bytes = match result {
                    Err(ErrorKind::WouldBlock) => &[][..],
                    Ok([]) | Err(_) => return reply,
                    Ok(bytes) => bytes,
                };
                for &byte in bytes {
                    self.command.push(byte);
                    if self.command.len() > COMMAND_LIMIT {
                        return reply;
                    }
                    if byte == b'\n' {
                        if self.command != STOP {
                            return reply;
                        }
                        reply.stop = true;
                        self.command.clear();
                    }
                }
                if matches!(event, Exchange::LastRead(_)) {
                    return reply;
                }
            }
            Exchange::Written(Ok(0)) => return reply,
            Exchange::Written(Ok(n)) => {
                self.unsent.drain(..n);
            }
            Exchange::Written(Err(ErrorKind::WouldBlock)) => {
                reply.next = Notify::Keep;
                return reply;
            }
            Exchange::Written(Err(_)) => {
                // A one-shot client may have sent its command and closed during the write.
                reply.next = Notify::LastRead;
                return reply;
            }
        }
        // Finish a partial line before sending the newest offset to a slow follower.
        if self.unsent.is_empty() && self.sent != Some(end) {
            self.unsent = format!("{end}\n").into_bytes();
            self.sent = Some(end);
        }
        reply.next = if self.wants_write() {
            Notify::Write
        } else {
            Notify::Keep
        };
        reply
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ErrorKind::{BrokenPipe, Interrupted, WouldBlock};
    use Forward::{Accept, DropWriter, Failed, Read, Write, Yield};
    use Pump::{Accepted, Begin, Written};

    #[test]
    fn input_polls_the_listener_only_without_a_connection() {
        let mut input = Input::new();
        assert_eq!(
            input.interests(false),
            Interests {
                write_stdin: false,
                read: Some(Source::Listener)
            }
        );
        assert_eq!(input.step(false, Begin), Accept);
        assert_eq!(input.step(false, Accepted), Yield);
        assert_eq!(input.step(false, Begin), Accept);
        assert_eq!(input.step(true, Accepted), Read(8192));
        assert_eq!(
            input.interests(true),
            Interests {
                write_stdin: false,
                read: Some(Source::Writer)
            }
        );
        assert_eq!(input.step(true, Pump::Read(Ok(b"first"))), Read(8192));
        assert_eq!(input.step(true, Pump::Read(Ok(b""))), DropWriter);
        assert_eq!(
            input.interests(false),
            Interests {
                write_stdin: true,
                read: Some(Source::Listener)
            }
        );
        assert_eq!(input.step(false, Begin), Write);
        assert_eq!(input.pending, b"first");
        let mut sent = input.pending[..2].to_vec();
        assert_eq!(input.step(false, Written(Ok(2))), Write);
        assert_eq!(input.pending, b"rst");
        assert_eq!(input.step(false, Written(Err(Interrupted))), Write);
        assert_eq!(input.pending, b"rst");
        assert_eq!(input.step(false, Written(Err(WouldBlock))), Accept);
        assert_eq!(input.step(true, Accepted), Read(8192));
        assert_eq!(input.step(true, Pump::Read(Ok(b"queued"))), Read(8192));
        assert_eq!(input.step(true, Pump::Read(Ok(b""))), DropWriter);
        assert_eq!(input.step(false, Begin), Write);
        assert_eq!(input.pending, b"rstqueued");
        sent.extend_from_slice(&input.pending);
        assert_eq!(input.step(false, Written(Ok(9))), Accept);
        assert_eq!(input.step(true, Accepted), Read(8192));
        assert_eq!(
            input.step(true, Pump::Read(Ok(b"caf\xc3\xa9 \xff\n"))),
            Read(8192)
        );
        assert_eq!(input.step(true, Pump::Read(Err(WouldBlock))), Yield);
        assert_eq!(input.step(true, Begin), Write);
        assert_eq!(input.step(true, Written(Err(WouldBlock))), Read(8192));
        assert_eq!(input.step(true, Pump::Read(Ok(b"marker\n"))), Read(8192));
        assert_eq!(input.step(true, Pump::Read(Err(BrokenPipe))), DropWriter);
        assert_eq!(input.step(false, Begin), Write);
        sent.extend_from_slice(&input.pending);
        assert_eq!(sent, b"firstqueuedcaf\xc3\xa9 \xff\nmarker\n");
        assert_eq!(input.step(false, Written(Ok(input.pending.len()))), Accept);
        assert_eq!(input.pending, b"");
        for result in [Ok(0), Err(BrokenPipe)] {
            let mut input = Input::new();
            assert_eq!(input.step(true, Begin), Read(8192));
            assert_eq!(input.step(true, Pump::Read(Ok(b"x"))), Read(8192));
            assert_eq!(input.step(true, Pump::Read(Err(WouldBlock))), Yield);
            assert_eq!(input.step(true, Begin), Write);
            assert_eq!(input.step(true, Written(result)), Failed);
        }
    }

    #[test]
    fn full_input_still_services_output_and_stop() {
        use crate::serve::lifetime::{Action, Event, Life, Limits, Pipe, Timer, Work, turn};
        use std::time::Duration;
        let mut input = Input::new();
        assert_eq!(input.step(true, Begin), Read(8192));
        for _ in 0..7 {
            assert_eq!(input.step(true, Pump::Read(Ok(&[1; 8192]))), Read(8192));
        }
        assert_eq!(input.step(true, Pump::Read(Ok(&[1; 8191]))), Read(1));
        assert_eq!(input.step(true, Pump::Read(Ok(b"x"))), Yield);
        assert_eq!(
            input.interests(true),
            Interests {
                write_stdin: true,
                read: None
            }
        );
        assert!(turn(false, true, false).eq([
            Work::Read(Pipe::Stdout),
            Work::Control,
            Work::Input,
            Work::EndTurn
        ]));
        let mut out = Output::new(16);
        let bytes = out.append(b"ready\nafter\n").unwrap().bytes;
        out.appended(bytes.len());
        assert_eq!(out.end, 12);
        let mut watcher = Watcher::default();
        assert_eq!(
            watcher.step(out.end, Exchange::Read(Ok(STOP))),
            Reply {
                stop: true,
                next: Notify::Write
            }
        );
        let delay = Duration::from_millis(31);
        let mut life = Life::new(Limits {
            size: 16,
            kill_delay: delay,
            output_grace: Duration::ZERO,
        });
        assert_eq!(
            life.step(Event::Stop),
            [Action::Term, Action::Arm(Timer::Kill, delay)]
        );
        assert_eq!(input.step(true, Begin), Write);
        assert_eq!(input.step(true, Written(Err(WouldBlock))), Yield);
        assert_eq!(input.pending.len(), 65536);
        assert_eq!(input.step(true, Begin), Write);
        assert_eq!(input.step(true, Written(Ok(3))), Write);
        assert_eq!(input.step(true, Written(Err(WouldBlock))), Read(3));
        assert_eq!(input.step(true, Pump::Read(Ok(b"abc"))), Yield);
        assert_eq!(&input.pending[65532..], b"xabc");
    }

    #[test]
    fn control_is_framed_per_watcher() {
        use Exchange::{LastRead, Read, Written};
        let write = Reply {
            stop: false,
            next: Notify::Write,
        };
        let drop = Reply {
            stop: false,
            next: Notify::Drop,
        };
        let mut a = Watcher::default();
        let mut b = Watcher::default();
        assert_eq!(a.step(0, Read(Ok(b"st"))), write);
        assert_eq!(b.step(0, Read(Ok(b"s"))), write);
        let keep = Reply {
            stop: false,
            next: Notify::Keep,
        };
        assert_eq!(a.step(0, Written(Err(WouldBlock))), keep);
        assert_eq!(b.step(0, Written(Err(WouldBlock))), keep);
        assert_eq!(
            a.step(0, Read(Ok(b"op\nstop\n"))),
            Reply {
                stop: true,
                next: Notify::Write
            }
        );
        assert_eq!(
            b.step(0, Read(Ok(b"top\nbad\n"))),
            Reply {
                stop: true,
                next: Notify::Drop
            }
        );
        for line in [b"close\n".as_slice(), b"Stop\n", b""] {
            assert_eq!(Watcher::default().step(0, Read(Ok(line))), drop);
        }
        let mut long = Watcher::default();
        assert_eq!(long.step(0, Read(Ok(&[b's'; 16]))), write);
        assert_eq!(long.step(0, Written(Ok(2))), keep);
        assert_eq!(long.step(0, Read(Ok(b"s"))), drop);
        assert_eq!(
            a.step(0, Written(Err(BrokenPipe))),
            Reply {
                stop: false,
                next: Notify::LastRead
            }
        );
        assert_eq!(
            a.step(0, LastRead(Ok(STOP))),
            Reply {
                stop: true,
                next: Notify::Drop
            }
        );
        let mut zero = Watcher::default();
        assert_eq!(zero.step(0, Read(Err(WouldBlock))), write);
        assert_eq!(zero.step(0, Written(Ok(0))), drop);
    }

    #[test]
    fn slow_watcher_finishes_its_line() {
        use Exchange::{Read, Written};
        let write = Reply {
            stop: false,
            next: Notify::Write,
        };
        let keep = Reply {
            stop: false,
            next: Notify::Keep,
        };
        let mut watcher = Watcher::default();
        let idle = Read(Err(WouldBlock));
        assert_eq!(watcher.step(0, idle), write);
        assert_eq!(watcher.unsent, b"0\n");
        let mut sent = watcher.unsent.clone();
        assert_eq!(watcher.step(0, Written(Ok(2))), keep);
        assert_eq!(watcher.step(0, idle), keep);
        assert!(!watcher.wants_write());
        assert_eq!(watcher.step(12, idle), write);
        assert_eq!(watcher.unsent, b"12\n");
        sent.push(watcher.unsent[0]);
        assert_eq!(watcher.step(12, Written(Ok(1))), write);
        assert_eq!(watcher.step(12, Written(Err(WouldBlock))), keep);
        assert!(watcher.wants_write());
        assert_eq!(
            watcher.step(45, Read(Ok(STOP))),
            Reply {
                stop: true,
                next: Notify::Write
            }
        );
        assert_eq!(watcher.unsent, b"2\n");
        assert_eq!(watcher.step(45, Written(Err(WouldBlock))), keep);
        assert_eq!(watcher.step(123, idle), write);
        assert_eq!(watcher.unsent, b"2\n");
        let mut fast = Watcher::default();
        assert_eq!(fast.step(123, idle), write);
        assert_eq!(fast.unsent, b"123\n");
        sent.extend_from_slice(&watcher.unsent);
        assert_eq!(watcher.step(123, Written(Ok(2))), write);
        sent.extend_from_slice(&watcher.unsent);
        assert_eq!(watcher.step(123, Written(Ok(4))), keep);
        assert_eq!(sent, b"0\n12\n123\n");
        assert!(!watcher.wants_write());
    }

    fn piece(output: &mut Output, bytes: &[u8], create: Option<u64>, expected: &[u8]) {
        let before = output.end;
        let append = output.append(bytes).unwrap();
        assert_eq!(
            append,
            Append {
                create,
                bytes: expected
            }
        );
        assert_eq!(output.end, before);
        output.appended(append.bytes.len());
        assert_eq!(output.end, before + expected.len() as u64);
    }

    #[test]
    fn stdout_alone_rotates() {
        let mut out = Output::new(4);
        piece(&mut out, b"abc", None, b"abc");
        piece(&mut out, b"defghi", None, b"d");
        assert_eq!(out.append(b""), None);
        piece(&mut out, b"efghi", Some(4), b"efgh");
        piece(&mut out, b"i", Some(8), b"i");
        piece(&mut out, b"\xff", None, b"\xff");
        assert_eq!(out.end, 10);

        let mut out = Output::new(16);
        piece(&mut out, b"first", None, b"first");
        out.stderr(&[0; 5000]);
        piece(&mut out, b"second\n", None, b"second\n");
        out.stderr(b"end\xff");
        assert_eq!(out.end, 12);
        assert_eq!(&out.tail[..4092], &[0; 4092]);
        assert_eq!(&out.tail[4092..], b"end\xff");
        assert!(
            crate::layout::diagnostic(&out.tail)
                .unwrap()
                .ends_with("end�")
        );
        let mut watcher = Watcher::default();
        assert_eq!(
            watcher.step(out.end, Exchange::Read(Err(WouldBlock))).next,
            Notify::Write
        );
        assert_eq!(watcher.unsent, b"12\n");
    }

    #[test]
    fn detached_output_uses_the_same_absolute_offsets() {
        let mut out = Output::new(16);
        piece(&mut out, b"tick 1\n", None, b"tick 1\n");
        assert_eq!(out.end, 7);
        let marker = b"echo written while nobody was following\n";
        piece(&mut out, marker, None, &marker[..9]);
        piece(&mut out, &marker[9..], Some(16), &marker[9..25]);
        piece(&mut out, &marker[25..], Some(32), &marker[25..]);
        let mut watcher = Watcher::default();
        assert_eq!(
            watcher.step(out.end, Exchange::Read(Err(WouldBlock))).next,
            Notify::Write
        );
        assert_eq!(watcher.unsent, b"47\n");
    }
}
