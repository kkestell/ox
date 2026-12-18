//! Wait on control notifications, not on reads of a growing regular file.

use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::holder::{lock_held, read_exit};
use crate::layout::{self, CONTROL, LOCK, invalid, segment};
use crate::serve::{readable, wait};

/// How often to check the holder lock until the first control notification.
const ATTACH_POLL: Duration = Duration::from_millis(100);

/// Reads a holder's output from an offset, waiting for more until the holder ends.
///
/// After EOF, [`crate::Holder::status`] distinguishes normal exit from a lost holder.
#[derive(Debug)]
pub struct Follower {
    dir: PathBuf,
    ctl: Option<BufReader<UnixStream>>,
    position: u64,
    end: u64,
    segment: Option<File>,
}

impl Follower {
    pub(crate) fn open(dir: &Path, position: u64) -> io::Result<Self> {
        if layout::segments(dir)?
            .first()
            .is_none_or(|&start| position < start)
        {
            return Err(io::ErrorKind::NotFound.into());
        }
        let ctl = match UnixStream::connect(dir.join(CONTROL)) {
            Ok(stream) => Some(BufReader::new(stream)),
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::ConnectionRefused
                        | io::ErrorKind::NotFound
                        | io::ErrorKind::ConnectionReset
                ) =>
            {
                None
            }
            Err(e) => return Err(e),
        };
        let mut follower = Self {
            dir: dir.to_owned(),
            ctl,
            position,
            end: 0,
            segment: None,
        };
        if follower.ctl.is_none() {
            follower.finish()?;
        }
        Ok(follower)
    }

    /// Offset of the next byte `read` returns.
    #[must_use]
    pub fn position(&self) -> u64 {
        self.position
    }

    fn wait(&mut self) -> io::Result<()> {
        // On macOS a connect racing listener close can succeed without ever
        // delivering EOF. The first byte confirms the holder accepted us.
        if self.segment.is_none()
            && let Some(ctl) = &self.ctl
        {
            let mut fds = [readable(ctl.get_ref())];
            loop {
                wait(&mut fds, Some(Instant::now() + ATTACH_POLL))?;
                if fds[0].revents != 0 {
                    break;
                }
                if !lock_held(&self.dir)? {
                    return self.finish();
                }
            }
        }
        let mut line = String::new();
        while self.position >= self.end
            && let Some(ctl) = &mut self.ctl
        {
            line.clear();
            match ctl.read_line(&mut line) {
                Ok(_) if line.ends_with('\n') => {
                    line.pop();
                    self.end = line
                        .parse()
                        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
                }
                Ok(_) => return self.finish(), // EOF, possibly mid-notification
                Err(e) if e.kind() == io::ErrorKind::ConnectionReset => return self.finish(),
                Err(e) => return Err(e),
            }
        }
        Ok(())
    }

    fn finish(&mut self) -> io::Result<()> {
        let lock = File::open(self.dir.join(LOCK))?;
        lock.lock_shared()?;
        let start = *layout::segments(&self.dir)?.last().ok_or_else(invalid)?;
        let end = start
            .checked_add(fs::metadata(self.dir.join(segment(start)))?.len())
            .ok_or_else(invalid)?;
        if read_exit(&self.dir)?.is_some_and(|record| record.end != end) {
            return Err(invalid());
        }
        self.end = end;
        self.ctl = None;
        Ok(())
    }

    // An offset ahead of the live end may belong to a segment not created until now.
    fn first_segment(&self) -> io::Result<File> {
        let start = layout::segments(&self.dir)?
            .into_iter()
            .rfind(|&n| n <= self.position)
            .ok_or(io::ErrorKind::NotFound)?;
        let mut file = File::open(self.dir.join(segment(start)))?;
        file.seek(SeekFrom::Start(self.position - start))?;
        Ok(file)
    }
}

impl Read for Follower {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        self.wait()?;
        if self.position >= self.end {
            return Ok(0);
        }
        if self.segment.is_none() {
            self.segment = Some(self.first_segment()?);
        }
        let file = self.segment.as_mut().expect("opened first segment");
        let limit = buf
            .len()
            .min(usize::try_from(self.end - self.position).unwrap_or(usize::MAX));
        let mut n = read_segment(file, &mut buf[..limit])?;
        if n == 0 {
            *file = File::open(self.dir.join(segment(self.position)))?;
            n = read_segment(file, &mut buf[..limit])?;
            if n == 0 {
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
        }
        self.position += n as u64;
        Ok(n)
    }
}

fn read_segment(file: &mut File, buf: &mut [u8]) -> io::Result<usize> {
    #[cfg(test)]
    tests::READS.update(|n| n + 1);
    file.read(buf)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::io::Write;
    use std::os::unix::net::UnixListener;
    use std::thread;

    thread_local! { pub(super) static READS: Cell<usize> = const { Cell::new(0) }; }

    #[test]
    fn lock_release_finishes_a_follower_without_a_first_notification_or_eof() {
        let dir = tempfile::tempdir_in("/tmp").unwrap();
        let lock = File::create(dir.path().join(LOCK)).unwrap();
        lock.lock().unwrap();
        fs::write(dir.path().join("out-0"), b"abc").unwrap();
        let listener = UnixListener::bind(dir.path().join(CONTROL)).unwrap();
        let mut follower = Follower::open(dir.path(), 1).unwrap();
        let (_silent, _) = listener.accept().unwrap();
        drop(lock);

        let (send, receive) = std::sync::mpsc::channel();
        let reader = thread::spawn(move || {
            let mut bytes = Vec::new();
            follower.read_to_end(&mut bytes).unwrap();
            send.send(bytes).unwrap();
        });
        let bytes = receive
            .recv_timeout(Duration::from_secs(10))
            .expect("test hung waiting for output after lock release");
        reader.join().unwrap();
        assert_eq!(bytes, b"bc");
    }

    #[test]
    fn waiting_follower_reads_nothing() {
        let dir = tempfile::Builder::new()
            .prefix("ur-")
            .tempdir_in("/tmp")
            .unwrap();
        File::create(dir.path().join("lock")).unwrap();
        let mut segment = File::create(dir.path().join("out-0")).unwrap();
        segment.write_all(b"abc").unwrap();
        let listener = UnixListener::bind(dir.path().join("ctl")).unwrap();
        let mut follower = Follower::open(dir.path(), 0).unwrap();
        let (mut ctl, _) = listener.accept().unwrap();
        ctl.write_all(b"3\n").unwrap();
        let mut buf = [0; 3];
        follower.read_exact(&mut buf).unwrap();
        assert_eq!(&buf, b"abc");
        let before = READS.get();
        let start = Instant::now();
        let delay = Duration::from_millis(200);
        let writer = thread::spawn(move || {
            thread::sleep(delay);
            segment.write_all(b"d").unwrap();
            ctl.write_all(b"4\n").unwrap();
        });
        assert_eq!(follower.read(&mut buf).unwrap(), 1);
        assert_eq!(buf[0], b'd');
        assert!(start.elapsed() >= delay);
        assert_eq!(READS.get(), before + 1);
        writer.join().unwrap();
    }
}
