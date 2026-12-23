use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::thread::{self, JoinHandle};

use ur_protocol::Page;

use super::*;

/// Answers one request with each of `answers` in turn. Returns its URL and, once all are given,
/// the requests' bodies.
fn site(answers: Vec<Vec<u8>>) -> (String, JoinHandle<Vec<String>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/", listener.local_addr().unwrap());
    let answer = move |answer: Vec<u8>| {
        let (mut stream, _) = listener.accept().unwrap();
        let mut reader = BufReader::new(&stream);
        let mut length = 0;
        for line in reader.by_ref().lines() {
            let line = line.unwrap().to_ascii_lowercase();
            if line.is_empty() {
                break;
            }
            if let Some(given) = line.strip_prefix("content-length:") {
                length = given.trim().parse().unwrap();
            }
        }
        let mut body = String::new();
        reader.take(length).read_to_string(&mut body).unwrap();
        stream.write_all(&answer).unwrap();
        body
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

/// An answer of Exa's whose text is `text`.
fn exa(text: &str) -> Vec<u8> {
    let message = serde_json::json!({"jsonrpc":"2.0", "id":1,
        "result":{"content":[{"type":"text", "text":text}]}});
    page(
        "text/event-stream",
        format!("event: message\ndata: {message}\n\n"),
    )
}

fn search(answers: Vec<Vec<u8>>, domains: &[&str]) -> (Result<Output, String>, Vec<String>) {
    let (exa, asked) = site(answers);
    let web = Web {
        exa,
        ..Web::default()
    };
    let call = WebCall::WebSearch {
        query: "red".into(),
        domains: domains.iter().copied().map(Into::into).collect(),
    };
    let result = web.run(&call, || false);
    (
        result.map_err(|error| format!("{error:#}")),
        asked.join().unwrap(),
    )
}

fn fetch(answer: Vec<u8>, offset: Option<usize>) -> Result<Output, String> {
    let (url, _) = site(vec![answer]);
    let result = Web::default().run(&WebCall::WebFetch { url, offset }, || false);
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
    let found = r#"{"results":[
        {"url":"https://a.example/", "title":"A", "highlights":["red", "maple"]},
        {"url":"https://b.example/", "title":null}]}"#;
    let busy = answer("429 Too Many Requests", "Retry-After: 0", "{}");
    let (output, asked) = search(vec![busy, exa(found)], &["a.example"]);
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
    let asked: serde_json::Value = serde_json::from_str(&asked[1]).unwrap();
    let arguments = &asked["params"]["arguments"];
    assert_eq!(arguments["query"], "red");
    assert_eq!(
        arguments["includeDomains"],
        serde_json::json!(["a.example"])
    );
}

#[test]
fn a_search_can_find_nothing() {
    let (output, _) = search(vec![exa(r#"{"requestId":"1", "searchTime":39.7}"#)], &[]);
    assert_eq!(output.unwrap(), Output::Pages { pages: Vec::new() });
}

#[test]
fn a_search_that_cannot_go_on_says_why() {
    let spent = answer("429 Too Many Requests", "Retry-After: 3600", "{}");
    let (spent, _) = search(vec![spent], &[]);
    assert!(spent.unwrap_err().contains("Try again later"));
    // Exa can explain itself in place of the pages.
    let (refused, _) = search(vec![exa("The query is too long.")], &[]);
    assert!(refused.unwrap_err().contains("The query is too long."));
    let call = WebCall::WebSearch {
        query: "red".into(),
        domains: Vec::new(),
    };
    let cancelled = Web::default().run(&call, || true).unwrap_err();
    assert!(cancelled.to_string().starts_with("your turn ended"));
}

#[test]
fn html_becomes_markdown_without_its_furniture() {
    let html = "<head><title>T</title></head><nav>Menu</nav><script>run()</script>\
        <h1>Red</h1><p>See <a href=\"/b\">maple</a>.</p><pre><code>let a;</code></pre>\
        <footer>Terms</footer>";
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
    let Output::Fetched { url, .. } = Web::default().run(&call, || false).unwrap() else {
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
