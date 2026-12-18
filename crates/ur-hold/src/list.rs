//! Discover published holders and resolve starts left by an earlier daemon.

use std::ffi::OsStr;
use std::fs::{self, File};
use std::io;
use std::path::Path;
use std::thread;
use std::time::Duration;

use crate::holder::held;
use crate::layout::{LOCK, optional};
use crate::{Holder, Id};

const START_POLL: Duration = Duration::from_millis(10);

/// What a `holders` directory contains.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Listing {
    /// Published holders, sorted by ID.
    pub published: Vec<Id>,
    /// Pending directories, sorted by ID. Unlocked ones include interrupted deletions.
    pub starting: Vec<Id>,
}

impl Listing {
    fn observe(&mut self, name: &OsStr, directory: bool) {
        let Some(name) = name.to_str().filter(|_| directory) else {
            return;
        };
        if let Ok(id) = name.parse() {
            self.published.push(id);
        } else if let Some(id) = name.strip_prefix(".start-").and_then(|s| s.parse().ok()) {
            self.starting.push(id);
        }
    }

    fn finish(mut self) -> Self {
        for ids in [&mut self.published, &mut self.starting] {
            ids.sort_unstable_by(|a, b| a.as_str().cmp(b.as_str()));
            ids.dedup();
        }
        // A rename during enumeration can show us both names.
        self.starting.retain(|id| {
            self.published
                .binary_search_by_key(&id.as_str(), Id::as_str)
                .is_err()
        });
        self
    }
}

/// Lists holders, ignoring unrelated names. A missing directory is empty.
///
/// # Errors
/// Returns the underlying error if the directory cannot be read.
pub fn list(holders: &Path) -> io::Result<Listing> {
    let mut result = Listing::default();
    if let Some(entries) = optional(fs::read_dir(holders))? {
        for entry in entries {
            let entry = entry?;
            result.observe(&entry.file_name(), entry.file_type()?.is_dir());
        }
    }
    Ok(result.finish())
}

enum Observation {
    Opened(io::Result<Holder>),
    Probed(Option<bool>),
    Elapsed,
    Removed(io::Result<()>),
    Exists(bool),
    Final(io::Result<Holder>),
}

#[derive(Debug)]
enum Resolution {
    Open,
    Probe,
    Delay(Duration),
    RemovePending,
    CheckPublished,
    OpenFinal,
    Return(Option<Holder>),
}

fn resolve(event: Observation) -> io::Result<Resolution> {
    Ok(match event {
        Observation::Opened(result) => match optional(result)? {
            Some(holder) => Resolution::Return(Some(holder)),
            None => Resolution::Probe,
        },
        Observation::Probed(Some(true)) => Resolution::Delay(START_POLL),
        Observation::Elapsed => Resolution::Open,
        Observation::Probed(Some(false) | None) => Resolution::RemovePending,
        Observation::Removed(result) => {
            optional(result)?;
            // A holder may rename and exit between the first open and the probe.
            Resolution::CheckPublished
        }
        Observation::Exists(true) => Resolution::OpenFinal,
        Observation::Exists(false) => Resolution::Return(None),
        Observation::Final(result) => Resolution::Return(Some(result?)),
    })
}

/// Waits for publication or removes an abandoned directory and returns `None`.
///
/// # Errors
/// Returns an error if the lock cannot be probed, the published holder cannot
/// be opened, or the abandoned directory cannot be removed.
pub fn wait_for_start(holders: &Path, id: &Id) -> io::Result<Option<Holder>> {
    let pending = holders.join(id.pending());
    let mut lock;
    let mut action = Resolution::Open;
    loop {
        action = resolve(match action {
            Resolution::Open => Observation::Opened(Holder::open(holders, id)),
            Resolution::Probe => {
                lock = optional(File::open(pending.join(LOCK)))?;
                Observation::Probed(
                    lock.as_ref()
                        .map(|file| held(file.try_lock_shared()))
                        .transpose()?,
                )
            }
            Resolution::Delay(duration) => {
                thread::sleep(duration);
                Observation::Elapsed
            }
            Resolution::RemovePending => Observation::Removed(fs::remove_dir_all(&pending)),
            Resolution::CheckPublished => {
                Observation::Exists(holders.join(id.as_str()).try_exists()?)
            }
            Resolution::OpenFinal => Observation::Final(Holder::open(holders, id)),
            Resolution::Return(result) => return Ok(result),
        })?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Observation::*;
    use Resolution::*;
    use std::os::unix::ffi::OsStrExt;

    #[test]
    fn listing_resolves_each_id_once() {
        let names = [
            "fixture2",
            ".start-fixture2",
            "aaaaaaaa",
            "aaaaaaaa",
            ".start-zzzzzzzz",
            ".start-bbbbbbbb",
            ".start-bbbbbbbb",
            ".start-invalid",
            "bad",
        ];
        for order in [names, {
            let mut reversed = names;
            reversed.reverse();
            reversed
        }] {
            let mut listing = Listing::default();
            for name in order {
                listing.observe(name.as_ref(), true);
            }
            listing.observe(OsStr::from_bytes(b"\xff"), true);
            listing.observe("cccccccc".as_ref(), false);
            let listing = listing.finish();
            assert!(
                listing
                    .published
                    .iter()
                    .map(Id::as_str)
                    .eq(["aaaaaaaa", "fixture2"])
            );
            assert!(
                listing
                    .starting
                    .iter()
                    .map(Id::as_str)
                    .eq(["bbbbbbbb", "zzzzzzzz"])
            );
        }
    }

    #[test]
    fn pending_start_follows_the_rename() {
        let missing = io::ErrorKind::NotFound;
        assert!(matches!(
            resolve(Opened(Err(missing.into()))).unwrap(),
            Probe
        ));
        assert!(
            matches!(resolve(Probed(Some(true))).unwrap(), Delay(d) if d == Duration::from_millis(10))
        );
        assert!(matches!(resolve(Elapsed).unwrap(), Open));
        assert!(matches!(
            resolve(Probed(Some(false))).unwrap(),
            RemovePending
        ));
        assert!(matches!(resolve(Probed(None)).unwrap(), RemovePending));
        assert!(matches!(
            resolve(Removed(Err(missing.into()))).unwrap(),
            CheckPublished
        ));
        assert!(matches!(resolve(Exists(true)).unwrap(), OpenFinal));
        assert_eq!(
            resolve(Final(Err(missing.into()))).unwrap_err().kind(),
            missing
        );
        assert!(matches!(resolve(Removed(Ok(()))).unwrap(), CheckPublished));
        assert!(matches!(resolve(Exists(false)).unwrap(), Return(None)));
        let denied = io::ErrorKind::PermissionDenied;
        for kind in [
            io::ErrorKind::Unsupported,
            io::ErrorKind::InvalidData,
            denied,
        ] {
            assert_eq!(resolve(Opened(Err(kind.into()))).unwrap_err().kind(), kind);
        }
        assert_eq!(
            resolve(Removed(Err(denied.into()))).unwrap_err().kind(),
            denied
        );
    }
}
