use std::thread;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail, ensure};
use ox_protocol::{Output, Page};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::Web;

/// Exa's MCP server, which answers without a key. Of its search tools, this one answers in JSON.
pub(crate) const EXA: &str = "https://mcp.exa.ai/mcp?tools=web_search_advanced_exa";

/// Pages one search returns.
const PAGES: usize = 8;
/// Characters shown of each, on average. Exa shows more of the pages that fit best.
const EXCERPT: usize = 1500;
/// How long a search waits for its turn. Exa refuses more than a few at once, for a second or so.
const TURN: Duration = Duration::from_secs(20);

#[derive(Deserialize)]
struct Found {
    /// Left out if there are none.
    #[serde(default)]
    results: Vec<Hit>,
}

#[derive(Deserialize)]
struct Hit {
    url: String,
    title: Option<String>,
    #[serde(default)]
    highlights: Vec<String>,
}

/// What Exa answers `request` with, once it takes it.
fn ask(web: &Web, request: &Value, cancelled: impl Fn() -> bool) -> Result<String> {
    let started = Instant::now();
    loop {
        ensure!(
            !cancelled(),
            "your turn ended before this search could begin"
        );
        let mut response = (web.agent.post(&web.exa))
            .config()
            .http_status_as_error(false)
            .build()
            .header("Accept", "application/json, text/event-stream")
            .content_type("application/json")
            .send(request.to_string())
            .context("reaching Exa, which searches the web")?;
        let status = response.status().as_u16();
        if status != 429 {
            let body = response.body_mut().read_to_string()?;
            ensure!(status == 200, "Exa answered {status}: {body}");
            return Ok(body);
        }
        let wait = response.headers().get("retry-after");
        let wait = wait.and_then(|seconds| seconds.to_str().ok()?.parse().ok());
        let wait = Duration::from_secs(wait.unwrap_or(1));
        if started.elapsed() + wait > TURN {
            bail!("Exa takes no more free searches for now. Try again later.");
        }
        thread::sleep(wait);
    }
}

/// The pages in the answer `body`.
fn pages(body: &str) -> Result<Vec<Page>> {
    // An event stream of one message, or the message alone.
    let message = body.lines().find_map(|line| line.strip_prefix("data: "));
    let message: Value = serde_json::from_str(message.unwrap_or(body))?;
    let text = message["result"]["content"][0]["text"].as_str();
    let text = text.with_context(|| message.to_string())?;
    // Exa explains a failure in place of the JSON.
    let found: Found = serde_json::from_str(text).with_context(|| text.to_owned())?;
    let pages = found.results.into_iter().map(|hit| Page {
        url: hit.url,
        title: hit.title.unwrap_or_default(),
        excerpt: hit.highlights.join("\n\n"),
    });
    Ok(pages.collect())
}

pub(crate) fn search(
    web: &Web,
    query: &str,
    domains: &[String],
    cancelled: impl Fn() -> bool,
) -> Result<Output> {
    let mut arguments = json!({"query":query, "numResults":PAGES, "enableHighlights":true,
        "highlightsMaxCharacters":EXCERPT});
    if !domains.is_empty() {
        arguments["includeDomains"] = json!(domains);
    }
    let request = json!({"jsonrpc":"2.0", "id":1, "method":"tools/call",
        "params":{"name":"web_search_advanced_exa", "arguments":arguments}});
    let body = ask(web, &request, cancelled)?;
    let pages = pages(&body).context("reading Exa's answer")?;
    Ok(Output::Pages { pages })
}
