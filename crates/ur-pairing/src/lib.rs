//! Pairs devices with `urd` over TLS on a port of its own.
//!
//! A device reads a pairing's code, which holds where it reaches `urd`, the fingerprint of the
//! certificate `urd` serves and a secret. The certificate's signature is elliptic-curve, the only
//! kind Apple's TLS accepts, so neither secrecy nor trust rests on it alone: the key exchange is
//! a post-quantum hybrid, and each side proves it holds the secret with a MAC of a value bound to
//! that one TLS connection.
//!
//! After the TLS handshake each side sends its proof as one JSON line, the device's first:
//!
//! ```text
//! {"proof":"<base64>"}
//! {"proof":"<base64>"}
//! ```
//!
//! `urd` answers a wrong proof with `{"error":"not paired"}` and hangs up. What follows the proofs
//! is the caller's.

mod device;
mod host;
mod pairing;

#[doc(inline)]
pub use device::{Device, Visitor};
#[doc(inline)]
pub use pairing::Pairing;
