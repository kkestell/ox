//! Ur's web tools: searching the web and reading its pages.

mod page;
mod search;

use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use ur_protocol::{Output, WebCall};
use ureq::Agent;
use ureq::tls::TlsConfig;

/// How long one request can take, redirects and all.
const PATIENCE: Duration = Duration::from_secs(30);

/// Reaches the web, for all sessions.
#[derive(Debug)]
pub struct Web {
    agent: Agent,
    /// Where to search.
    exa: String,
}

impl Default for Web {
    fn default() -> Self {
        let tls = TlsConfig::builder()
            .unversioned_rustls_crypto_provider(Arc::new(rustls_graviola::default_provider()));
        let config = Agent::config_builder()
            .tls_config(tls.build())
            .timeout_global(Some(PATIENCE))
            // Some sites refuse a client that doesn't look like a browser.
            .user_agent("Mozilla/5.0 (compatible)");
        Self {
            agent: config.build().into(),
            exa: search::EXA.into(),
        }
    }
}

impl Web {
    /// Carry out `call`. A search that waits for its turn gives up once `cancelled`.
    ///
    /// # Errors
    /// If the call fails or was cancelled.
    pub fn run(&self, call: &WebCall, cancelled: impl Fn() -> bool) -> Result<Output> {
        match call {
            WebCall::WebSearch { query, domains } => {
                search::search(self, query, domains, cancelled)
            }
            WebCall::WebFetch { url, offset } => page::fetch(&self.agent, url, offset.unwrap_or(0)),
        }
    }
}

#[cfg(test)]
mod tests;
