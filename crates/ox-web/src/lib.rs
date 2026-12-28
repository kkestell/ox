//! Ox's web tools: searching the web and reading its pages.

mod page;
mod search;

use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use ox_protocol::{Output, WebCall};
use ureq::Agent;
use ureq::tls::{Certificate, RootCerts, TlsConfig};

/// How long one request can take, redirects and all.
const PATIENCE: Duration = Duration::from_secs(30);

/// Reaches the web, for all sessions.
#[derive(Debug)]
pub struct Web {
    agent: Agent,
    /// Where to search.
    brave: String,
}

impl Default for Web {
    fn default() -> Self {
        // The computer's own certificates, as a company's proxy can sign what passes through it.
        let certificates = rustls_native_certs::load_native_certs().certs;
        let certificates = (certificates.iter()).map(|one| Certificate::from_der(one).to_owned());
        let tls = TlsConfig::builder()
            .root_certs(RootCerts::from(certificates))
            .unversioned_rustls_crypto_provider(Arc::new(rustls_graviola::default_provider()));
        let config = Agent::config_builder()
            .tls_config(tls.build())
            .timeout_global(Some(PATIENCE))
            // Some sites refuse a client that doesn't look like a browser.
            .user_agent("Mozilla/5.0 (compatible)");
        Self {
            agent: config.build().into(),
            brave: search::BRAVE.into(),
        }
    }
}

impl Web {
    /// Carry out `call`, a search with the user's `key` for Brave Search. One that waits for its
    /// turn gives up once `cancelled`.
    ///
    /// # Errors
    /// If the call fails or was cancelled, or is a search without a key.
    pub fn run(
        &self,
        call: &WebCall,
        key: Option<&str>,
        cancelled: impl Fn() -> bool,
    ) -> Result<Output> {
        match call {
            WebCall::WebSearch { query, domains } => {
                search::search(self, key, query, domains, cancelled)
            }
            WebCall::WebFetch { url, offset } => page::fetch(&self.agent, url, offset.unwrap_or(0)),
        }
    }

    /// Search with `key`, to see that Brave takes it.
    ///
    /// # Errors
    /// If the search fails.
    pub fn check(&self, key: &str) -> Result<()> {
        search::search(self, Some(key), "Brave Search", &[], || false).map(drop)
    }
}

#[cfg(test)]
mod tests;
