use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::thread::{self, JoinHandle};

use ox_protocol::Page;

use super::*;

/// Answers one request with each of `answers` in turn. Returns its URL and, once all are given,
/// the head, in lower case, and body of each request.
fn site(answers: Vec<Vec<u8>>) -> (String, JoinHandle<Vec<(String, String)>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/", listener.local_addr().unwrap());
    let answer = move |answer: Vec<u8>| {
        let (mut stream, _) = listener.accept().unwrap();
        let mut reader = BufReader::new(&stream);
        let (mut head, mut length) = (String::new(), 0);
        for line in reader.by_ref().lines() {
            let line = line.unwrap().to_ascii_lowercase();
            if line.is_empty() {
                break;
            }
            if let Some(given) = line.strip_prefix("content-length:") {
                length = given.trim().parse().unwrap();
            }
            head += &(line + "\n");
        }
        let mut body = String::new();
        reader.take(length).read_to_string(&mut body).unwrap();
        stream.write_all(&answer).unwrap();
        (head, body)
    };
    (
        url,
        thread::spawn(|| answers.into_iter().map(answer).collect()),
    )
}

fn answer(status: &str, header: &str, body: impl AsRef<[u8]>) -> Vec<u8> {
    let body = body.as_ref();
    let length = body.len();
    let head = format!(
        "HTTP/1.1 {status}\r\n{header}\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n"
    );
    [head.as_bytes(), body].concat()
}

fn page(kind: &str, body: impl AsRef<[u8]>) -> Vec<u8> {
    answer("200 OK", &format!("Content-Type: {kind}"), body)
}

/// Brave's refusal of a search, which has `error` in it and can be asked again after `reset` seconds.
fn refusal(status: &str, reset: u32, error: &serde_json::Value) -> Vec<u8> {
    let body = serde_json::json!({"type":"ErrorResponse", "error":error}).to_string();
    answer(status, &format!("X-RateLimit-Reset: {reset}, 292062"), body)
}

fn red(domains: &[&str]) -> WebCall {
    WebCall::WebSearch {
        query: "red".into(),
        domains: domains.iter().copied().map(Into::into).collect(),
    }
}

/// What a search with the key `<key>` comes to, and the head and body of each request it made.
fn search(
    answers: Vec<Vec<u8>>,
    domains: &[&str],
) -> (Result<Output, String>, Vec<(String, String)>) {
    let (brave, asked) = site(answers);
    let web = Web {
        brave,
        ..Web::default()
    };
    let result = web.run(&red(domains), Some("<key>"), || false);
    (
        result.map_err(|error| format!("{error:#}")),
        asked.join().unwrap(),
    )
}

fn fetch(answer: Vec<u8>, offset: Option<usize>) -> Result<Output, String> {
    let (url, _) = site(vec![answer]);
    let result = Web::default().run(&WebCall::WebFetch { url, offset }, None, || false);
    result.map_err(|error| format!("{error:#}"))
}

fn text(output: Output) -> (String, Option<usize>) {
    match output {
        Output::Fetched { text, next, .. } => (text, next),
        output => panic!("not a page: {output:?}"),
    }
}

#[test]
fn a_search_waits_its_turn_and_returns_the_pages() {
    let found = r#"{"grounding":{"generic":[
        {"url":"https://a.example/", "title":"A", "snippets":["red", "maple"]},
        {"url":"https://b.example/", "title":"", "snippets":[]}], "map":[]}, "sources":{}}"#;
    let limited = serde_json::json!({"code":"RATE_LIMITED", "detail":"Too fast"});
    let busy = refusal("429 Too Many Requests", 0, &limited);
    let found = page("application/json", found);
    let (output, asked) = search(vec![busy, found], &["a.example", "b.example"]);
    let page = |url: &str, title: &str, excerpt: &str| Page {
        url: url.into(),
        title: title.into(),
        excerpt: excerpt.into(),
    };
    let pages = vec![
        page("https://a.example/", "A", "red\n\nmaple"),
        page("https://b.example/", "", ""),
    ];
    assert_eq!(output.unwrap(), Output::Pages { pages });
    assert_eq!(asked[0], asked[1]);
    let (head, body) = &asked[1];
    assert!(head.contains("x-subscription-token: <key>\n"), "{head}");
    let body: serde_json::Value = serde_json::from_str(body).unwrap();
    assert_eq!(body["q"], "red");
    assert_eq!(
        body["goggles"],
        "$discard\n$boost,site=a.example\n$boost,site=b.example"
    );
}

#[test]
fn a_search_can_find_nothing() {
    let nothing = r#"{"grounding":{"generic":[], "map":[]}, "sources":{}}"#;
    let (output, asked) = search(vec![page("application/json", nothing)], &[]);
    assert_eq!(output.unwrap(), Output::Pages { pages: Vec::new() });
    assert!(!asked[0].1.contains("goggles"));
}

#[test]
fn a_search_that_cannot_go_on_says_why() {
    let refused = |status, reset, error| {
        let (refused, _) = search(vec![refusal(status, reset, &error)], &[]);
        refused.unwrap_err()
    };
    let limited = serde_json::json!({"code":"RATE_LIMITED", "detail":"Too fast"});
    assert!(refused("429 Too Many Requests", 3600, limited).contains("Too fast"));
    let spent = serde_json::json!({"code":"QUOTA_LIMITED", "detail":"Quota spent"});
    assert!(refused("429 Too Many Requests", 0, spent).contains("Quota spent"));
    let long = serde_json::json!({"code":"VALIDATION", "detail":"Unable to validate",
        "meta":{"errors":[{"msg":"The query is too long."}]}});
    assert!(refused("422 Unprocessable Entity", 0, long).contains("The query is too long."));
    let (broken, _) = search(vec![answer("502 Bad Gateway", "X: x", "<html>")], &[]);
    assert!(broken.unwrap_err().contains("502"));

    let web = Web::default();
    let cancelled = web.run(&red(&[]), Some("<key>"), || true).unwrap_err();
    assert!(cancelled.to_string().starts_with("your turn ended"));
    let keyless = web.run(&red(&[]), None, || false).unwrap_err();
    assert!(keyless.to_string().contains("Settings > Web Search"));
}

#[test]
fn html_becomes_markdown_without_its_furniture() {
    let html = "<head><title>T</title></head><nav>Menu</nav><script>run()</script>\
        <form><button>Go</button><h1>Red</h1><p>See <a href=\"/b\">maple</a>.</p>\
        <pre><code>let a;</code></pre></form><footer>Terms</footer>";
    let output = fetch(page("text/html; charset=utf-8", html), None).unwrap();
    assert_eq!(
        text(output),
        ("# Red\n\nSee [maple](/b).\n\n```\nlet a;\n```".into(), None)
    );
}

#[test]
fn a_page_keeps_the_section_asked_for() {
    let (site, _) = site(vec![page("text/plain", "red")]);
    let asked = format!("{site}a#maple");
    let call = WebCall::WebFetch {
        url: asked.clone(),
        offset: None,
    };
    let Output::Fetched { url, .. } = Web::default().run(&call, None, || false).unwrap() else {
        panic!("not a page");
    };
    assert_eq!(url, asked);
}

#[test]
fn a_long_page_comes_in_parts_that_make_the_whole() {
    // Lines of characters longer than a byte, then one line that no part can hold.
    let whole = "é maple\n".repeat(5000) + &"é".repeat(40_000);
    let (mut read, mut offset) = (String::new(), None);
    loop {
        let output = fetch(page("text/plain", &whole), offset).unwrap();
        let (part, next) = text(output);
        assert!(!part.is_empty() && part.len() <= 32 * 1024);
        read += &part;
        if next.is_none() {
            break;
        }
        offset = next;
    }
    assert_eq!(read, whole);
    let past = fetch(page("text/plain", "red"), Some(3)).unwrap_err();
    assert!(past.contains("has 3 bytes"), "{past}");
}

#[test]
fn a_page_that_cannot_be_read_says_why() {
    let missing = fetch(answer("404 Not Found", "X: x", ""), None).unwrap_err();
    assert!(missing.contains("404"), "{missing}");
    let binary = fetch(page("application/pdf", b"%PDF-1.7\xff"), None).unwrap_err();
    assert!(binary.contains("is application/pdf, not text"), "{binary}");
    // Converting the second would overflow the stack.
    let nested = |depth| fetch(page("text/html", "<code>".repeat(depth) + "red"), None);
    assert!(text(nested(120).unwrap()).0.contains("red"));
    let deep = nested(1000).unwrap_err();
    assert!(deep.contains("nesting depth"), "{deep}");
}
