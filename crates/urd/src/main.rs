//! `urd`, the per-user Ur daemon that runs holders and serves clients.

use mimalloc::MiMalloc;

#[global_allocator]
static GLOBAL: MiMalloc = MiMalloc;

fn main() {}
