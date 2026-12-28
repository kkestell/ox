//! Sessions and their transcripts as text for another session's agent.

use ox_protocol::{Author, Item, Message, SessionInfo, SessionState, Stop, ToolStatus};

use crate::told;

/// Characters of entries in a page.
const PAGE: usize = 20_000;
/// Characters shown of a tool call's arguments or of a message waiting.
const SUMMARY: usize = 200;

/// `text` in at most `length` characters, the last a mark if that cuts any.
fn cut(text: &str, length: usize) -> String {
    if text.chars().nth(length).is_none() {
        return text.into();
    }
    text.chars().take(length - 1).chain(['…']).collect()
}

fn said(
    Message {
        from, text, images, ..
    }: &Message,
) -> String {
    match from {
        Author::User if !images.is_empty() => {
            format!("User, attaching {} image(s): {text}", images.len())
        }
        Author::User => format!("User: {text}"),
        Author::Ox => format!("Ox: {text}"),
        Author::Session(name) => format!("Message from {name}: {text}"),
        // Its output is a tool's result, which stays the agent's own.
        Author::Command {
            description,
            exit,
            stopped,
            ..
        } => {
            let how = told::ended(*exit, *stopped);
            format!("Shell command “{description}” ended: {how}")
        }
        // Its output too.
        Author::Job {
            description, exit, ..
        } => match exit {
            Some(exit) => {
                let how = told::ended(*exit, false);
                format!("Scheduled job “{description}” printed something: {how}")
            }
            None => format!("Scheduled job “{description}” was deleted: {text}"),
        },
        Author::PullRequest { url, .. } => format!("News of {url}: {text}"),
    }
}

/// `item` as an entry, or `None` for a thought, which stays the agent's own.
fn entry(item: &Item) -> Option<String> {
    let entry = match item {
        Item::Message(message) => said(message),
        Item::Text { thinking: true, .. } => return None,
        Item::Text { text, .. } => format!("Agent: {text}"),
        Item::Tool {
            name,
            arguments,
            status,
            ..
        } => {
            let status = match status {
                ToolStatus::Pending => "requested",
                ToolStatus::Running => "running",
                ToolStatus::Succeeded => "succeeded",
                ToolStatus::Failed => "failed",
                ToolStatus::NotRun => "not run",
                ToolStatus::Unknown => "outcome unknown",
            };
            let arguments = cut(&arguments.to_string(), SUMMARY);
            format!("Tool {name}, {status}: {arguments}")
        }
        Item::Outcome(outcome) => outcome.to_string(),
    };
    Some(cut(&entry, PAGE))
}

/// The last entries of `items` that fit a page, oldest first, under a line saying how to read
/// any before them. Only the items before position `before` count, if it is given.
pub fn page(items: &[Item], before: Option<usize>) -> String {
    let mut left = PAGE;
    let mut entries = Vec::new();
    let end = before.unwrap_or(items.len());
    for (position, item) in items.iter().enumerate().take(end).rev() {
        let Some(entry) = entry(item) else {
            continue;
        };
        let length = entry.chars().count();
        if length > left {
            let next = position + 1;
            entries.push(format!(
                "Earlier entries: call read_session with before {next}."
            ));
            break;
        }
        left -= length;
        entries.push(entry);
    }
    entries.reverse();
    entries.join("\n\n")
}

/// A message its session's agent has yet to take.
pub fn waiting(message: &Message) -> String {
    format!("Not yet taken: {}", cut(&said(message), SUMMARY))
}

/// What `session` is doing and whether a message can reach it.
pub fn state(session: &SessionInfo) -> String {
    let state = match &session.state {
        SessionState::Starting => "starting".into(),
        SessionState::Ready => "idle".into(),
        SessionState::Working { .. } if session.asking => {
            "waiting for the user to allow a tool call".into()
        }
        SessionState::Working { .. } => "working".into(),
        SessionState::Interrupting(_) => "being interrupted".into(),
        SessionState::Stopping => "stopping".into(),
        SessionState::Stopped(Stop::Parked | Stop::Interrupted) => "idle, no agent running".into(),
        SessionState::Stopped(Stop::Failed(error)) => format!("failed: {error}"),
        SessionState::Stopped(Stop::Exited(exit)) => format!("agent exited: {exit:?}"),
    };
    if session.paused {
        format!("{state}; stopped by the user, so it takes no messages until they prompt it")
    } else {
        state
    }
}

#[cfg(test)]
mod tests {
    use ox_protocol::Outcome;
    use serde_json::json;

    use super::*;

    fn text(text: &str, thinking: bool) -> Item {
        Item::Text {
            text: text.into(),
            thinking,
            complete: true,
        }
    }

    fn message(from: Author) -> Item {
        Item::Message(Message {
            from,
            text: "go".into(),
            images: Vec::new(),
            skill: None,
        })
    }

    #[test]
    fn a_page_shows_what_was_said_and_done() {
        let items = [
            message(Author::User),
            message(Author::Session("tests".into())),
            text("hm", true),
            Item::Tool {
                id: "t".into(),
                name: "Bash".into(),
                arguments: json!({"command":"é".repeat(SUMMARY)}),
                status: ToolStatus::Failed,
                result: vec![json!("output")],
            },
            text("done", false),
            Item::Outcome(Outcome::Failed("no login".into())),
        ];
        let shown = "é".repeat(SUMMARY - r#"{"command":"…"#.chars().count());
        let expected = [
            "User: go",
            "Message from tests: go",
            &format!(r#"Tool Bash, failed: {{"command":"{shown}…"#),
            "Agent: done",
            "Turn failed: no login",
        ];
        assert_eq!(page(&items, None), expected.join("\n\n"));
    }

    #[test]
    fn pages_cover_every_entry_once() {
        let long = "é".repeat(PAGE);
        let items = [
            text("first", false),
            text(&long, false),
            text("last", false),
        ];
        let earlier = |next| format!("Earlier entries: call read_session with before {next}.");
        assert_eq!(page(&items, None), format!("{}\n\nAgent: last", earlier(2)));
        let kept = "é".repeat(PAGE - "Agent: …".chars().count());
        assert_eq!(
            page(&items, Some(2)),
            format!("{}\n\nAgent: {kept}…", earlier(1))
        );
        assert_eq!(page(&items, Some(1)), "Agent: first");
    }
}
