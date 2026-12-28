//! HTTP requests to the providers.

use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use serde_json::Value;
use ureq::Agent;
use ureq::config::AutoHeaderValue;
use ureq::http::Response;
use ureq::tls::{Certificate, RootCerts, TlsConfig};
use ureq::{Body, RequestBuilder};

/// How long a provider can stay silent, as models do while they think.
const SILENCE: Duration = Duration::from_mins(5);

/// How long a request that involves no model can take.
const PATIENCE: Duration = Duration::from_secs(20);

/// A client that gives any answer, whatever its status.
pub fn client() -> Agent {
    // The computer's own certificates, as a company's proxy can sign what passes through it.
    let certificates = rustls_native_certs::load_native_certs().certs;
    let certificates = (certificates.iter()).map(|one| Certificate::from_der(one).to_owned());
    let tls = TlsConfig::builder()
        .root_certs(RootCerts::from(certificates))
        .unversioned_rustls_crypto_provider(Arc::new(rustls_graviola::default_provider()));
    let config = Agent::config_builder()
        .tls_config(tls.build())
        .timeout_connect(Some(PATIENCE))
        .timeout_per_read(Some(SILENCE))
        .http_status_as_error(false)
        // Compression can hold back events of a stream.
        .accept_encoding(AutoHeaderValue::None)
        .user_agent(concat!("ox/", env!("CARGO_PKG_VERSION")));
    config.build().into()
}

/// Read the JSON at `url`, sending `headers`.
pub fn get(client: &Agent, url: &str, headers: &[(&str, String)]) -> Result<Value> {
    let request = with(client.get(url), headers);
    let answer = request.config().timeout_global(Some(PATIENCE)).build();
    json(url, answer.call().with_context(|| format!("asking {url}"))?)
}

/// Post a form to `url` and read the JSON it answers with.
pub fn post_form(client: &Agent, url: &str, form: &[(&str, &str)]) -> Result<Value> {
    let request = client.post(url).config().timeout_global(Some(PATIENCE));
    let answer = request.build().send_form(form.iter().copied());
    json(url, answer.with_context(|| format!("asking {url}"))?)
}

/// `request` with `headers`.
pub fn with<B>(request: RequestBuilder<B>, headers: &[(&str, String)]) -> RequestBuilder<B> {
    let add =
        |request: RequestBuilder<B>, (name, value): &(&str, String)| request.header(*name, value);
    headers.iter().fold(request, add)
}

fn json(url: &str, mut answer: Response<Body>) -> Result<Value> {
    let text = answer.body_mut().read_to_string()?;
    if !answer.status().is_success() {
        bail!("{url} answered {}: {}", answer.status(), text.trim());
    }
    serde_json::from_str(&text).with_context(|| format!("{url} didn’t answer in JSON"))
}
