//! A test child that counts ticks and echoes input until asked to exit.

use std::io::{self, BufRead, Write};
use std::process;
use std::thread;
use std::time::Duration;

fn main() {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let millis = match args.as_slice() {
        [] => Some(1000),
        [flag] if flag == "--version" => {
            println!("ur-ticker {}", env!("UR_BUILD_ID"));
            return;
        }
        [flag, n] if flag == "--interval" => n.to_str().and_then(|n| n.parse().ok()),
        _ => None,
    };
    let Some(millis) = millis else {
        eprintln!("usage: ur-ticker [--version | --interval <milliseconds>]");
        process::exit(2);
    };
    line(b"tick 1\n", None);
    thread::spawn(echo);
    for n in 2..=u64::MAX {
        thread::sleep(Duration::from_millis(millis));
        line(format!("tick {n}\n").as_bytes(), None);
    }
}

fn echo() {
    let mut input = io::stdin().lock();
    let mut buf = b"echo ".to_vec();
    loop {
        buf.truncate(b"echo ".len());
        match input.read_until(b'\n', &mut buf) {
            Err(_) => process::exit(1),
            Ok(0) => return line(b"eof\n", None),
            Ok(_) => {}
        }
        if !buf.ends_with(b"\n") {
            buf.push(b'\n');
        }
        let status = match &buf[b"echo ".len()..buf.len() - 1] {
            b"exit" => Some(0),
            command => command
                .strip_prefix(b"exit ")
                .and_then(|s| str::from_utf8(s).ok()?.parse().ok()),
        };
        line(&buf, status);
    }
}

// Keep the lock through exit so no tick can follow the final echo.
fn line(bytes: &[u8], status: Option<i32>) {
    let mut out = io::stdout().lock();
    if out.write_all(bytes).is_err() {
        process::exit(1);
    }
    if let Some(status) = status {
        process::exit(status);
    }
}
