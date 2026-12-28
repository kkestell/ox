use std::thread;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail, ensure};
use ox_protocol::{Output, Page};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::Web;

/// Brave's search for agents, which answers with what the pages say about the query.
pub(crate) const BRAVE: &str = "https://api.search.brave.com/res/v1/llm/context";

/// Pages one search returns.
const PAGES: usize = 8;
/// About how many tokens of them, together. Brave shows more of the pages that fit best.
const TOKENS: usize = 4096;
/// How long a search waits for its turn. Brave takes so many a second, by the user's plan.
const TURN: Duration = Duration::from_secs(20);

#[derive(Deserialize)]
struct Found {
    grounding: Grounding,
}

#[derive(Deserialize)]
struct Grounding {
    generic: Vec<Hit>,
}

#[derive(Deserialize)]
struct Hit {
    url: String,
    title: String,
    snippets: Vec<String>,
}

/// What Brave answers `request` with, once it takes it.
fn ask(web: &Web, key: &str, request: &Value, cancelled: impl Fn() -> bool) -> Result<String> {
    let started = Instant::now();
    loop {
        ensure!(
            !cancelled(),
            "your turn ended before this search could begin"
        );
        let mut response = (web.agent.post(&web.brave))
            .config()
            .http_status_as_error(false)
            .build()
            .header("X-Subscription-Token", key)
            .content_type("application/json")
            .send(request.to_string())
            .context("reaching Brave, which searches the web")?;
        let status = response.status();
        let body = response.body_mut().read_to_string()?;
        if status == 200 {
            return Ok(body);
        }
        // What stands between the two can answer in another form.
        let refusal: Value = serde_json::from_str(&body).unwrap_or_default();
        let error = &refusal["error"];
        // The first of its limits is the one for each second.
        let reset = response.headers().get("x-ratelimit-reset");
        let reset = reset.and_then(|resets| resets.to_str().ok()?.split(',').next()?.parse().ok());
        let wait = Duration::from_secs(reset.unwrap_or(1));
        if error["code"] == "RATE_LIMITED" && started.elapsed() + wait <= TURN {
            thread::sleep(wait);
            continue;
        }
        let invalid = error["meta"]["errors"][0]["msg"].as_str();
        match invalid.or(error["detail"].as_str()) {
            Some(why) => bail!("Brave refused the search: {why}"),
            None => bail!("Brave answered {status}"),
        }
    }
}

pub(crate) fn search(
    web: &Web,
    key: Option<&str>,
    query: &str,
    domains: &[String],
    cancelled: impl Fn() -> bool,
) -> Result<Output> {
    let key = key.context(
        "searching the web needs a key for Brave Search, which the user can add in Ox, in \
            Settings > Web Search",
    )?;
    let mut request = json!({"q":query, "count":PAGES, "maximum_number_of_tokens":TOKENS});
    if !domains.is_empty() {
        // Unlike the query's `site:`, this finds nothing rather than pages from elsewhere.
        let sites = domains
            .iter()
            .map(|domain| format!("\n$boost,site={domain}"));
        request["goggles"] = json!(format!("$discard{}", sites.collect::<String>()));
    }
    let body = ask(web, key, &request, cancelled)?;
    let found: Found = serde_json::from_str(&body).context("reading Brave's answer")?;
    let pages = found.grounding.generic.into_iter().map(|hit| Page {
        url: hit.url,
        title: hit.title,
        excerpt: hit.snippets.join("\n\n"),
    });
    Ok(Output::Pages {
        pages: pages.collect(),
    })
}
