use std::io::{self, BufRead, Write};

use serde::Serialize;
use serde::de::DeserializeOwned;

/// Writes `message` as one JSON line with a single `write_all`.
///
/// # Errors
/// Returns a serialization or write error.
pub fn write_message<T: Serialize>(mut writer: impl Write, message: &T) -> io::Result<()> {
    let mut line = serde_json::to_vec(message)?;
    line.push(b'\n');
    writer.write_all(&line)
}

/// Reads one JSON line, returning `None` at end of input between messages.
///
/// # Errors
/// Returns a read error or [`io::ErrorKind::InvalidData`] for an incomplete or malformed line.
pub fn read_message<T: DeserializeOwned>(mut reader: impl BufRead) -> io::Result<Option<T>> {
    let mut line = Vec::new();
    reader.read_until(b'\n', &mut line)?;
    if line.is_empty() {
        return Ok(None);
    }
    if !line.ends_with(b"\n") {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "unterminated message",
        ));
    }
    serde_json::from_slice(&line)
        .map(Some)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Request;

    #[test]
    fn read_message_rejects_malformed_lines() {
        let request = r#"{"id":7,"type":"list_harnesses"}"#;
        let lines = format!("{request}\n{request}\n");
        let mut input = lines.as_bytes();
        for _ in 0..2 {
            assert_eq!(read_message::<Request>(&mut input).unwrap().unwrap().id, 7);
        }
        assert_eq!(read_message::<Request>(&mut input).unwrap(), None);
        for line in [
            request,
            "not json\n",
            "{\n",
            "{\"id\":7,\"type\":\"unknown\"}\n",
            "{\"id\":7,\"type\":\"start_child\",\"token\":\"\",\"name\":\"a b\",\"message\":\"\"}\n",
        ] {
            assert_eq!(
                read_message::<Request>(line.as_bytes()).unwrap_err().kind(),
                io::ErrorKind::InvalidData
            );
        }
    }
}
