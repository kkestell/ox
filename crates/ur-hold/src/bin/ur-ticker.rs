//! A test child that counts ticks and echoes input until asked to exit.

use std::ffi::OsString;
use std::io::{self, BufRead, Write};
use std::process;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

#[derive(Debug, PartialEq, Eq)]
enum Mode {
    Version(Vec<u8>),
    Count(Duration),
    Usage,
}

fn mode(args: &[OsString], build: &str) -> Mode {
    match args {
        [] => Mode::Count(Duration::from_secs(1)),
        [flag] if flag == "--version" => Mode::Version(format!("ur-ticker {build}\n").into_bytes()),
        [flag, n] if flag == "--interval" => n
            .to_str()
            .and_then(|s| s.parse().ok())
            .map_or(Mode::Usage, |n| Mode::Count(Duration::from_millis(n))),
        _ => Mode::Usage,
    }
}

enum Ticker {
    Counting { next: u64, interval: Duration },
    Done,
}

#[derive(Clone, Copy)]
enum Event<'a> {
    Tick,
    Line(&'a [u8]),
    Eof,
    ReadFailed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Next {
    Arm(Duration),
    Read,
    EndReader,
    Exit(i32),
}

#[derive(Debug, PartialEq, Eq)]
struct Output {
    bytes: Vec<u8>,
    next: Next,
}

impl Ticker {
    fn new(interval: Duration) -> Self {
        Self::Counting { next: 1, interval }
    }

    fn step(&mut self, event: Event<'_>) -> Option<Output> {
        let Self::Counting { next, interval } = self else {
            return None;
        };
        let (bytes, next) = match event {
            Event::Tick => {
                let bytes = format!("tick {next}\n").into_bytes();
                let after = if *next == u64::MAX {
                    Next::Exit(0)
                } else {
                    *next += 1;
                    Next::Arm(*interval)
                };
                (bytes, after)
            }
            Event::Line(line) => {
                let command = line.strip_suffix(b"\n").unwrap_or(line);
                let code = match command {
                    b"exit" => Some(0),
                    _ => command
                        .strip_prefix(b"exit ")
                        .and_then(|s| str::from_utf8(s).ok()?.parse().ok()),
                };
                (
                    [b"echo ", command, b"\n"].concat(),
                    code.map_or(Next::Read, Next::Exit),
                )
            }
            Event::Eof => (b"eof\n".to_vec(), Next::EndReader),
            Event::ReadFailed => (Vec::new(), Next::Exit(1)),
        };
        if matches!(next, Next::Exit(_)) {
            *self = Self::Done;
        }
        Some(Output { bytes, next })
    }

    fn written(&mut self, next: Next, success: bool) -> Next {
        if !success {
            *self = Self::Done;
            return Next::Exit(1);
        }
        next
    }
}

// Keep the lock through exit so no tick can follow the final echo.
fn deliver(ticker: &Mutex<Ticker>, event: Event<'_>) -> Option<Next> {
    let mut ticker = ticker.lock().unwrap();
    let output = ticker.step(event)?;
    let next = ticker.written(
        output.next,
        io::stdout().lock().write_all(&output.bytes).is_ok(),
    );
    if let Next::Exit(code) = next {
        process::exit(code);
    }
    Some(next)
}

fn main() {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let interval = match mode(&args, env!("UR_BUILD_ID")) {
        Mode::Version(bytes) => return io::stdout().write_all(&bytes).unwrap(),
        Mode::Usage => {
            eprintln!("usage: ur-ticker [--version | --interval <milliseconds>]");
            process::exit(2);
        }
        Mode::Count(interval) => interval,
    };
    let ticker = Arc::new(Mutex::new(Ticker::new(interval)));
    let mut next = deliver(&ticker, Event::Tick);
    let reader = Arc::clone(&ticker);
    thread::spawn(move || {
        let mut input = io::stdin().lock();
        let mut buf = Vec::new();
        loop {
            buf.clear();
            let event = match input.read_until(b'\n', &mut buf) {
                Err(_) => Event::ReadFailed,
                Ok(0) => Event::Eof,
                Ok(_) => Event::Line(&buf),
            };
            if deliver(&reader, event) != Some(Next::Read) {
                break;
            }
        }
    });
    while let Some(Next::Arm(delay)) = next {
        thread::sleep(delay);
        next = deliver(&ticker, Event::Tick);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Event::*;
    use Next::*;

    #[test]
    fn ticker_version_reports_the_build_without_ticking() {
        for build in ["dev", "ab12"] {
            assert_eq!(
                mode(&["--version".into()], build),
                Mode::Version(format!("ur-ticker {build}\n").into_bytes())
            );
        }
        assert_eq!(mode(&[], "dev"), Mode::Count(Duration::from_millis(1000)));
        assert_eq!(
            mode(&["--interval".into(), "0".into()], "dev"),
            Mode::Count(Duration::ZERO)
        );
        assert_eq!(
            mode(&["--interval".into(), "-1".into()], "dev"),
            Mode::Usage
        );
        assert_eq!(mode(&["--unknown".into()], "dev"), Mode::Usage);
    }

    fn expect(ticker: &mut Ticker, event: Event<'_>, bytes: &[u8], next: Next) {
        let output = ticker.step(event).unwrap();
        assert_eq!(output.bytes, bytes);
        assert_eq!(ticker.written(output.next, true), next);
    }

    #[test]
    fn ticks_and_echoes_share_one_end() {
        let interval = Duration::from_millis(23);
        let mut ticker = Ticker::new(interval);
        expect(&mut ticker, Tick, b"tick 1\n", Arm(interval));
        expect(
            &mut ticker,
            Line(b"caf\xc3\xa9 \xff\n"),
            b"echo caf\xc3\xa9 \xff\n",
            Read,
        );
        expect(&mut ticker, Line(b"abc"), b"echo abc\n", Read);
        expect(&mut ticker, Line(b"exit nope\n"), b"echo exit nope\n", Read);
        expect(&mut ticker, Line(b"exit 7 \n"), b"echo exit 7 \n", Read);
        expect(&mut ticker, Eof, b"eof\n", EndReader);
        expect(&mut ticker, Tick, b"tick 2\n", Arm(interval));

        let mut ticker = Ticker::new(interval);
        expect(&mut ticker, Tick, b"tick 1\n", Arm(interval));
        expect(&mut ticker, Tick, b"tick 2\n", Arm(interval));
        expect(&mut ticker, Line(b"exit 7\n"), b"echo exit 7\n", Exit(7));
        assert_eq!(ticker.step(Tick), None);

        let mut ticker = Ticker::new(interval);
        expect(&mut ticker, Tick, b"tick 1\n", Arm(interval));
        expect(&mut ticker, Line(b"exit"), b"echo exit\n", Exit(0));
        assert_eq!(ticker.step(Tick), None);
    }

    #[test]
    fn failures_end_counting() {
        let mut ticker = Ticker::new(Duration::ZERO);
        let output = ticker.step(Line(b"exit 7\n")).unwrap();
        assert_eq!(ticker.written(output.next, false), Exit(1));
        assert_eq!(ticker.step(Tick), None);
        let mut ticker = Ticker::new(Duration::ZERO);
        expect(&mut ticker, ReadFailed, b"", Exit(1));
        assert_eq!(ticker.step(Tick), None);
    }
}
