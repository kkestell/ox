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
//! The **Holder directory** section of `docs/roadmap.md` specifies the on-disk and socket format.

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
