use anyhow::{Context, Result, anyhow, ensure};
use htmd::HtmlToMarkdown;
use htmd::options::{NestingDepthLimit, Options};
use ox_protocol::Output;
use ureq::{Agent, ResponseExt};

/// Bytes of a page's text that one call returns. The whole result stays under the 50,000
/// characters past which Claude Code saves it to a file instead of showing it.
const BUDGET: usize = 32 * 1024;
/// Bytes read of a page.
const LIMIT: u64 = 10 << 20;

/// How deep a page's elements can nest. The converter recurses, and running out of stack would
/// end `oxd`: in a debug build a thread's 2 MiB last for some 390 of the costliest elements.
/// Real pages nest a few dozen deep.
const DEPTH: usize = 128;

/// What a page has beside its content. Not forms, as some sites wrap the whole page in one.
const FURNITURE: [&str; 10] = [
    "head", "script", "style", "noscript", "template", "svg", "iframe", "nav", "footer", "button",
];

/// The part of `text` that starts at `offset`, up to what one call returns, and where the next
/// starts, if there is more. A part ends with a line if it can.
fn part(text: &str, offset: usize) -> Result<(&str, Option<usize>)> {
    let start = text.floor_char_boundary(offset);
    ensure!(
        start == 0 || start < text.len(),
        "there is nothing at offset {offset}: the text has {} bytes",
        text.len()
    );
    let end = text.floor_char_boundary(start + BUDGET);
    if end == text.len() {
        return Ok((&text[start..], None));
    }
    let end = text[start..end]
        .rfind('\n')
        .map_or(end, |at| start + at + 1);
    Ok((&text[start..end], Some(end)))
}

pub(crate) fn fetch(agent: &Agent, url: &str, offset: usize) -> Result<Output> {
    let mut response = agent
        .get(url)
        // Many documentation sites have their pages in Markdown too.
        .header("Accept", "text/markdown, text/html;q=0.9, */*;q=0.8")
        .call()
        .with_context(|| url.to_owned())?;
    let mut found = response.get_uri().to_string();
    // A request leaves out the section its URL names.
    if let Some((_, section)) = url.split_once('#') {
        found = format!("{found}#{section}");
    }
    let body = response.body_mut();
    let kind = body.mime_type().unwrap_or("of no stated type").to_owned();
    let bytes = body.with_config().limit(LIMIT).read_to_vec();
    let bytes = bytes.with_context(|| url.to_owned())?;
    let text = if kind == "text/html" {
        let options = Options {
            nesting_depth_limit: NestingDepthLimit::Error(DEPTH),
            ..Options::default()
        };
        let converter = HtmlToMarkdown::builder()
            .options(options)
            .skip_tags(FURNITURE.into());
        converter
            .build()
            .convert(&*String::from_utf8_lossy(&bytes))
            .with_context(|| url.to_owned())?
    } else {
        let text = String::from_utf8(bytes);
        text.map_err(|_error| anyhow!("{url} is {kind}, not text. shell can download it."))?
    };
    let (text, next) = part(&text, offset)?;
    Ok(Output::Fetched {
        url: found,
        text: text.into(),
        next,
    })
}
