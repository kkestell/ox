//! Finding the user's words in what was said.

use anyhow::Result;
use regex::{Regex, RegexBuilder};

/// How much of a text an excerpt has before the word it is for, and in all, in characters. A phone
/// shows three lines.
const BEFORE: usize = 40;
const LONGEST: usize = 240;

/// The words of a search, which a text has in any order and case.
pub(super) struct Words(Vec<Regex>);

impl Words {
    pub fn new(text: &str) -> Result<Self> {
        let words = text.split_whitespace().map(|word| {
            let pattern = regex::escape(word);
            RegexBuilder::new(&pattern).case_insensitive(true).build()
        });
        Ok(Self(words.collect::<Result<_, _>>()?))
    }

    /// The part of `text` around the first of the words in it, on one line, if it has them all.
    pub fn excerpt(&self, text: &str) -> Option<String> {
        let found = self.0.iter().map(|word| Some(word.find(text)?.start()));
        let first = found.collect::<Option<Vec<_>>>()?.into_iter().min()?;
        let before = &text[..first];
        let start = match before.char_indices().rev().nth(BEFORE - 1) {
            None | Some((0, _)) => 0,
            // At the next word, unless a long one leads up to the one found.
            Some((cut, _)) => before[cut..]
                .find(char::is_whitespace)
                .map_or(cut, |space| cut + space),
        };
        let rest = &text[start..];
        let end = rest.char_indices().nth(LONGEST).map(|(end, _)| end);
        // Without the Markdown the reader doesn't see there: fences, and marks before or around
        // words.
        let shown = rest[..end.unwrap_or(rest.len())].split_whitespace();
        let words: Vec<_> = shown
            .filter(|word| !word.starts_with("```") && !word.chars().all(|c| c == '#'))
            .map(|word| word.replace("**", "").replace('`', ""))
            .collect();
        let (lead, tail) = (
            if start > 0 { "…" } else { "" },
            if end.is_some() { "…" } else { "" },
        );
        Some(format!("{lead}{}{tail}", words.join(" ")))
    }
}

#[test]
fn a_text_has_every_word_in_any_order_and_case() {
    let words = Words::new(" drafts  RECONNECT ").unwrap();
    assert_eq!(
        words.excerpt("## It reconnected.\n\n```sh\nThe **Drafts** in `app`\nstayed."),
        Some("It reconnected. The Drafts in app stayed.".into())
    );
    assert_eq!(words.excerpt("It reconnected."), None);
    assert_eq!(Words::new(" ").unwrap().excerpt("It reconnected."), None);
    let odd = Words::new("a.b(").unwrap();
    assert_eq!(odd.excerpt("axb("), None);
    assert_eq!(odd.excerpt("call a.b()"), Some("call a.b()".into()));
}

#[test]
fn an_excerpt_of_a_long_text_starts_shortly_before_the_word() {
    let text = format!("{} naïve İstanbul {}", "é ".repeat(200), "ü ".repeat(200));
    let excerpt = Words::new("istanbul").unwrap().excerpt(&text);
    assert_eq!(excerpt, None, "a dotted İ is another letter");
    let excerpt = Words::new("STANBUL").unwrap().excerpt(&text).unwrap();
    assert!(excerpt.starts_with("…é "), "{excerpt}");
    assert!(excerpt.contains("naïve İstanbul ü"), "{excerpt}");
    assert!(excerpt.ends_with("ü…"), "{excerpt}");
    assert!(excerpt.chars().count() <= LONGEST + 2);
}
