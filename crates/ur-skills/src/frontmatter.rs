//! The fields at the top of a `SKILL.md`. They pass for YAML, but skills in the wild often hold
//! what a YAML parser refuses, such as a colon in an unquoted description, so this reads only the
//! lines `key: value` and those that continue a value.

use std::collections::HashMap;

/// The line above and below the fields.
const FENCE: &str = "---";

/// The fields of `text`, and what follows them: all of `text` if it has none.
pub(crate) fn parse(text: &str) -> (HashMap<&str, String>, &str) {
    let mut fields = HashMap::new();
    let mut lines = text.split_inclusive('\n');
    if lines.next().map(str::trim_end) != Some(FENCE) {
        return (fields, text);
    }
    let mut last = None;
    while let Some(line) = lines.next() {
        if line.trim_end() == FENCE {
            let rest = lines.map(str::len).sum::<usize>();
            return (fields, &text[text.len() - rest..]);
        }
        if line.starts_with([' ', '\t']) {
            if let Some(value) = last.and_then(|key| fields.get_mut(key)) {
                *value = format!("{value} {}", line.trim()).trim().into();
            }
        } else if let Some((key, value)) = line.split_once(':') {
            fields.insert(key.trim(), scalar(value.trim()).into());
            last = Some(key.trim());
        }
    }
    (HashMap::new(), text)
}

/// `value` without its quotes, or nothing if it only says that the value is on the next lines.
fn scalar(value: &str) -> &str {
    if [">", "|", ">-", "|-"].contains(&value) {
        return "";
    }
    let quoted = ['"', '\'']
        .iter()
        .find_map(|&quote| value.strip_prefix(quote)?.strip_suffix(quote));
    quoted.unwrap_or(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fields_are_read_as_skills_write_them() {
        let text = "---\r\nname: \"ship\"\nhint: '[a] [b]'\ndescription: >-\n  Ship it: to\n\n  \
                    users.\nplain: Use when: asked\n  or not\n# comment\n---\n\nBody\n---\nmore";
        let (fields, body) = parse(text);
        assert_eq!(fields["name"], "ship");
        assert_eq!(fields["hint"], "[a] [b]");
        assert_eq!(fields["description"], "Ship it: to users.");
        assert_eq!(fields["plain"], "Use when: asked or not");
        assert_eq!(body, "\nBody\n---\nmore");
    }

    #[test]
    fn text_without_closed_fields_is_all_body() {
        for text in [
            "",
            "Body",
            "---\nname: ship\nBody",
            "\n---\nname: ship\n---",
        ] {
            let (fields, body) = parse(text);
            assert!(fields.is_empty(), "{text}");
            assert_eq!(body, text);
        }
        let (fields, body) = parse("---\nname: ship\n---");
        assert_eq!((&*fields["name"], body), ("ship", ""));
    }
}
