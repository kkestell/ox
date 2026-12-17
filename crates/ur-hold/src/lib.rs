//! Starts and reads holders: processes that keep one child running independently of `urd`.
//!
//! ```no_run
//! use ur_hold::Starter;
//! let holder = Starter::new("ur-hold", "/tmp/holders", "echo").arg("hello").start()?;
//! std::io::copy(&mut holder.follow(0)?, &mut std::io::stdout())?;
//! println!("{:?}", holder.status()?);
//! # Ok::<(), std::io::Error>(())
//! ```
//!
//! # Holder directory, version 3
//!
//! Each holder owns one directory under a holders directory, and the directory
//! is the whole interface between a holder and its readers. It has mode `0700`,
//! numbers are unpadded decimal, and `\n` denotes a line feed:
//!
//! - `version`: `3\n`.
//! - `build`: the build identifier of the `ur-hold` that wrote the directory, then `\n`.
//! - `lock`: empty, exclusively locked with `flock` by the holder for its whole life.
//!   The descriptor is close-on-exec, so the child never holds it.
//! - `pid`: the holder's process ID, then `\n`.
//! - `child`: the child's process ID, then `\n`.
//! - `in`: a Unix socket. Bytes written to it go to the child's standard input.
//!   The holder reads one connection to its end before accepting the next from
//!   the socket's backlog. Ending a connection leaves the child's input open.
//!   The holder stops reading when its 64 KiB buffer is full; the kernel also
//!   buffers bytes in the socket and stdin pipe. If forwarding fails, the holder
//!   stops the child as for `stop\n`.
//! - `ctl`: a Unix socket for control and output notifications. A connection
//!   receives the current end offset and updates as `<offset>\n`. A slow reader
//!   may skip intermediate offsets. `stop\n` sends `SIGTERM` and, if the child
//!   is still running after the kill delay (five seconds by default), `SIGKILL`.
//!   Any other line, or a command longer than 16 bytes, makes the holder drop
//!   the connection.
//! - `out-<offset>`: the child's standard output, stored in segments named by
//!   the offset of their first byte. An offset counts only standard output,
//!   starting at zero, and never resets. The holder creates `out-0` before
//!   publication and starts a new segment when the current one reaches a size
//!   limit (256 KiB by default). A segment is closed once a
//!   later segment or the `exit` record exists. Readers may remove closed segments
//!   they have consumed, keeping the latest until removing the directory.
//! - `stderr`: the last 4 KiB of the child's standard error, saved before `exit`.
//! - `exit`: `code <status>\n` or `signal <number>\n`, then `end <offset>\n`,
//!   then `input failed\n` only if a forwarding failure triggered the stop.
//!   The holder writes `exit.tmp` after the child exits and both pipes reach
//!   end of file, or once the output grace (one second by default) has passed
//!   since the child exited if a descendant keeps either pipe open. It renames
//!   the file into place before releasing its lock.
//!
//! [`Holder::open`] returns `Unsupported` for any other numeric version and leaves
//! the directory as it is. A change to the format takes a new version number.
//!
//! # Start
//!
//! `ur-hold` closes every descriptor above 2, calls `setsid`, takes the lock,
//! writes its files, binds `in` and `ctl`, and starts the child, all in
//! `.start-<id>`. Renaming that directory to `<id>` publishes the holder. An
//! unlocked `.start-` directory, or one without a lock file, is a failed start
//! or an interrupted [`Holder::remove`], which renames the directory back to
//! `.start-<id>` before deleting it. [`wait_for_start`] removes such a directory.
//!
//! # Status
//!
//! A published holder whose lock is held is running, possibly still draining
//! output. Once the lock is free, a valid `exit` record means the child exited;
//! a missing record means the holder was lost. An invalid record is an error.

mod exit;
mod follow;
mod holder;
mod layout;
mod list;
mod serve;
mod start;

#[doc(inline)]
pub use exit::{ChildExit, ExitRecord};
#[doc(inline)]
pub use follow::Follower;
#[doc(inline)]
pub use holder::{Holder, Status};
#[doc(inline)]
pub use layout::Id;
#[doc(inline)]
pub use list::{Listing, list, wait_for_start};
#[doc(inline)]
pub use serve::run;
#[doc(inline)]
pub use start::Starter;
