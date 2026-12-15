use std::io::{self, BufRead, Write};

use serde::Serialize;
use serde::de::DeserializeOwned;

/// The longest line either side accepts, including its line feed.
pub const MAX_LINE: usize = 1 << 20;

/// Writes `message` as one JSON line with a single `write_all`.
///
/// # Errors
/// Returns a serialization or write error, or [`io::ErrorKind::InvalidData`] if the line is too long.
pub fn write_message<T: Serialize>(mut writer: impl Write, message: &T) -> io::Result<()> {
    let mut line = serde_json::to_vec(message)?;
    line.push(b'\n');
    if line.len() > MAX_LINE {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "message too long",
        ));
    }
    writer.write_all(&line)
}

/// Reads one JSON line, returning `None` at end of input between messages.
///
/// # Errors
/// Returns a read error or [`io::ErrorKind::InvalidData`] for an incomplete, oversized or malformed line.
pub fn read_message<T: DeserializeOwned>(reader: impl BufRead) -> io::Result<Option<T>> {
    let mut line = Vec::new();
    reader.take(MAX_LINE as u64).read_until(b'\n', &mut line)?;
    if line.is_empty() {
        return Ok(None);
    }
    if !line.ends_with(b"\n") {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "unterminated or oversized message",
        ));
    }
    // Serde also accepts positional arrays for structs. Our protocol uses named fields only.
    if !line.trim_ascii_start().starts_with(b"{") {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "expected a JSON object",
        ));
    }
    serde_json::from_slice(&line)
        .map(Some)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Hello, Request};

    #[test]
    fn read_message_rejects_malformed_lines() {
        let request = r#"{"id":7,"type":"list_clients"}"#;
        let lines = format!("{request}\n{request}\n");
        let mut input = lines.as_bytes();
        for _ in 0..2 {
            assert_eq!(read_message::<Request>(&mut input).unwrap().unwrap().id, 7);
        }
        assert_eq!(read_message::<Request>(&mut input).unwrap(), None);
        let oversized = format!("{request}{}\n", " ".repeat(MAX_LINE - request.len()));
        for line in [
            request,
            "not json\n",
            "{\n",
            "{\"id\":7,\"type\":\"unknown\"}\n",
            &oversized,
        ] {
            assert_eq!(
                read_message::<Request>(line.as_bytes()).unwrap_err().kind(),
                io::ErrorKind::InvalidData
            );
        }
        assert_eq!(
            read_message::<Hello>(&b"[1,\"ur\",\"dev\",123]\n"[..])
                .unwrap_err()
                .kind(),
            io::ErrorKind::InvalidData
        );
    }

    #[test]
    fn line_limit_includes_the_line_feed() {
        let mut hello = Hello {
            protocol: 1,
            name: String::new(),
            build: "test".into(),
            pid: 1,
        };
        let overhead = serde_json::to_vec(&hello).unwrap().len() + 1;
        hello.name = "x".repeat(MAX_LINE - overhead);
        let mut line = Vec::new();
        write_message(&mut line, &hello).unwrap();
        assert_eq!(line.len(), MAX_LINE);
        assert_eq!(
            read_message::<Hello>(line.as_slice()).unwrap().unwrap(),
            hello
        );
        hello.name.push('x');
        line.clear();
        assert_eq!(
            write_message(&mut line, &hello).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
        assert_eq!(line.len(), 0);
    }
}
