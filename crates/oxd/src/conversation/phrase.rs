//! Finding a phrase in what was said, as the reader sees it.

use anyhow::Result;
use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd};
use regex::{Regex, RegexBuilder};

/// A phrase to find, in any case.
pub(super) struct Phrase(Regex);

impl Phrase {
    /// The phrase `text`, unless it is blank. Any space in it stands for any other, since the reader
    /// can't tell one from the end of a line that wraps.
    pub fn new(text: &str) -> Result<Option<Self>> {
        let words: Vec<_> = text.split_whitespace().map(regex::escape).collect();
        if words.is_empty() {
            return Ok(None);
        }
        let mut pattern = RegexBuilder::new(&words.join(r"\s+"));
        Ok(Some(Self(pattern.case_insensitive(true).build()?)))
    }

    /// How many times `text` has the phrase.
    pub fn count(&self, text: &str) -> usize {
        self.0.find_iter(text).count()
    }

    /// How many times what `markdown` shows has the phrase, which no two blocks share. The apps
    /// highlight it in the text they show, so this reads the Markdown they do.
    pub fn count_shown(&self, markdown: &str) -> usize {
        let mut count = 0;
        // The text so far of a paragraph, a table's cell or another block.
        let mut block = String::new();
        let options = Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH;
        for event in Parser::new_ext(markdown, options) {
            match event {
                Event::Start(
                    Tag::Emphasis
                    | Tag::Strong
                    | Tag::Strikethrough
                    | Tag::Link { .. }
                    | Tag::Image { .. },
                )
                | Event::End(
                    TagEnd::Emphasis
                    | TagEnd::Strong
                    | TagEnd::Strikethrough
                    | TagEnd::Link
                    | TagEnd::Image,
                ) => {}
                Event::Start(_) | Event::End(_) => {
                    count += self.count(&block);
                    block.clear();
                }
                // The apps show HTML as it is written.
                Event::Text(text)
                | Event::Code(text)
                | Event::Html(text)
                | Event::InlineHtml(text) => block.push_str(&text),
                Event::SoftBreak | Event::HardBreak => block.push('\n'),
                _ => {}
            }
        }
        count + self.count(&block)
    }
}

/// What the apps' tests count too, in the text their own Markdown libraries make.
#[test]
fn a_phrase_counts_where_the_reader_sees_it() {
    #[derive(serde::Deserialize)]
    struct Case {
        markdown: String,
        phrase: String,
        count: usize,
    }
    let cases = include_str!("../../tests/fixtures/phrases.json");
    for case in serde_json::from_str::<Vec<Case>>(cases).unwrap() {
        let phrase = Phrase::new(&case.phrase).unwrap().unwrap();
        let count = phrase.count_shown(&case.markdown);
        assert_eq!(count, case.count, "{} in {}", case.phrase, case.markdown);
    }
}
