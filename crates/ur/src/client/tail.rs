//! A bounded preview. Only a displayed line commits a resume position.

use std::collections::VecDeque;
use std::io;

pub(super) const TAIL_LINES: u8 = 5;
const PREVIEW_BYTES: usize = 4096;

#[derive(Default)]
pub(super) struct Tail {
    lines: VecDeque<Line>,
    partial: Vec<u8>,
    received: u64,
}

pub(super) struct Line {
    pub end: u64,
    pub text: String,
}

impl Tail {
    pub fn lines(&self) -> impl Iterator<Item = &Line> {
        self.lines.iter()
    }

    pub fn received(&self) -> u64 {
        self.received
    }

    pub fn resume_offset(&self) -> u64 {
        self.lines.back().map_or(0, |line| line.end)
    }

    pub fn rewind(&mut self) {
        self.partial.clear();
        self.received = self.resume_offset();
    }

    pub fn append(&mut self, offset: u64, bytes: &[u8]) -> io::Result<bool> {
        if offset != self.received || offset.checked_add(bytes.len() as u64).is_none() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "invalid output offset",
            ));
        }
        let before = self.resume_offset();
        for part in bytes.split_inclusive(|&byte| byte == b'\n') {
            let complete = part.strip_suffix(b"\n");
            let content = complete.unwrap_or(part);
            let keep = content.len().min(PREVIEW_BYTES - self.partial.len());
            self.partial.extend_from_slice(&content[..keep]);
            self.received += part.len() as u64;
            if complete.is_some() {
                let mut text = String::from_utf8_lossy(&self.partial).into_owned();
                if self.received - self.resume_offset() - 1 > PREVIEW_BYTES as u64 {
                    text.push('…');
                }
                self.partial.clear();
                if self.lines.len() == usize::from(TAIL_LINES) {
                    self.lines.pop_front();
                }
                self.lines.push_back(Line {
                    end: self.received,
                    text,
                });
            }
        }
        Ok(self.resume_offset() != before)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tail_counts_wire_bytes_and_keeps_only_complete_lines() {
        let bytes = b"a\n\n\xc3\xa9\n\xff\nend";
        for split in 0..=bytes.len() {
            let mut tail = Tail::default();
            tail.append(0, &bytes[..split]).unwrap();
            tail.append(split as u64, &bytes[split..]).unwrap();
            let lines = || {
                tail.lines()
                    .map(|line| (line.text.as_str(), line.end))
                    .collect::<Vec<_>>()
            };
            assert_eq!(lines(), [("a", 2), ("", 3), ("é", 6), ("�", 8)]);
            assert_eq!(tail.received(), 11);
            tail.append(10, b"bad\n").unwrap_err();
            tail.append(12, b"bad\n").unwrap_err();
            assert!(tail.append(11, b"\n").unwrap());
            assert!(!tail.append(12, &[b'x'; PREVIEW_BYTES]).unwrap());
            assert!(!tail.append(4108, b"too long").unwrap());
            assert!(tail.append(4116, b"\nnext\n").unwrap());
            let long = format!("{}…", "x".repeat(PREVIEW_BYTES));
            assert_eq!(
                tail.lines()
                    .map(|line| (line.text.as_str(), line.end))
                    .collect::<Vec<_>>(),
                [
                    ("é", 6),
                    ("�", 8),
                    ("end", 12),
                    (&*long, 4117),
                    ("next", 4122)
                ]
            );
            assert_eq!(tail.resume_offset(), 4122);
        }
    }
}
