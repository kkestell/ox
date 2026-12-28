//! What agents are told of their tool calls and shell commands.

use std::fmt::Write;
use std::time::{Duration, SystemTime};

use anyhow::{Result, bail};
use jiff::Timestamp;
use jiff::tz::TimeZone;
use ox_protocol::{ChildExit, HarnessModel, JobInfo, Output, Page, ProcessInfo, ProcessState};
use serde_json::json;

/// Milliseconds since the Unix epoch.
pub(crate) fn now() -> u64 {
    let time = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH);
    let time = time.expect("the clock is past 1970").as_millis();
    u64::try_from(time).expect("the clock is before the year 584 million")
}

/// How a command ended, and whether it was asked to.
pub(crate) fn ended(exit: ChildExit, stopped: bool) -> String {
    let how = match exit {
        ChildExit::Code(code) => format!("exit code {code}"),
        ChildExit::Signal(signal) => format!("signal {signal}"),
    };
    if stopped {
        format!("stopped, {how}")
    } else {
        how
    }
}

fn state(state: &ProcessState) -> String {
    match state {
        ProcessState::Waiting | ProcessState::Background => "running".into(),
        ProcessState::Stopping => "stopping".into(),
        ProcessState::Ended { exit, stopped, .. } => ended(*exit, *stopped),
    }
}

/// The command `id`, how it is going and what it printed.
pub(crate) fn process(id: &str, state: &str, printed: &str) -> String {
    format!("Process {id}, {state}:\n{printed}")
}

/// `process` as a line of a list.
fn listed(process: &ProcessInfo) -> String {
    let end = match process.state {
        ProcessState::Ended { at, .. } => at,
        _ => now(),
    };
    let ran = Duration::from_millis(end.saturating_sub(process.started));
    let line = json!({"process_id":process.id, "description":process.description,
        "command":process.command, "state":state(&process.state), "seconds":ran.as_secs()});
    line.to_string()
}

/// The time `at`, in milliseconds since the Unix epoch, by the computer's clock.
fn local(at: u64) -> String {
    let at = i64::try_from(at).ok();
    let at = at.and_then(|at| Timestamp::from_millisecond(at).ok());
    let at = at.expect("the clock is before the year 9999");
    let at = at.to_zoned_datetime(TimeZone::system());
    at.strftime("%Y-%m-%d %H:%M").to_string()
}

/// `job` as a line of a list.
fn scheduled(job: &JobInfo) -> String {
    let last = job.last.map(|last| {
        let how = ended(last.exit, false);
        format!("{}, {how}", local(last.at))
    });
    let line = json!({"job_id":job.id, "description":job.description, "command":job.command,
        "directory":job.directory, "schedule":job.schedule, "next_run":local(job.next),
        "running":job.running.is_some(), "last_run":last});
    line.to_string()
}

/// The models a child session can run on, one to a line.
pub(crate) fn models(models: &[HarnessModel]) -> String {
    if models.is_empty() {
        return "Only your own, at your own effort: leave out harness and settings.".into();
    }
    let lines = models.iter().map(|HarnessModel { harness, model }| {
        let efforts: Vec<_> = model.efforts.iter().map(|effort| &effort.value).collect();
        let line = json!({"harness":harness, "model":model.id, "name":model.name,
            "efforts":efforts});
        line.to_string()
    });
    lines.collect::<Vec<_>>().join("\n")
}

/// `rows` of a search, one to a line, and what it left out.
fn found(rows: impl Iterator<Item = String>, more: bool, skipped: Option<&str>) -> String {
    let skipped = skipped.map(|error| format!("[Not everything was searched: {error}]"));
    let more = more.then(|| "[There is more. Narrow the search with a path or glob.]".into());
    let lines = rows.chain(skipped).chain(more);
    let text: String = lines.map(|line| line + "\n").collect();
    if text.is_empty() {
        return "Nothing matches. Hidden and ignored files are skipped unless path names them."
            .into();
    }
    text
}

fn read(first: usize, lines: &[String], cut: bool, next: Option<usize>) -> Result<String> {
    if lines.is_empty() {
        return Ok("[The file is empty.]".into());
    }
    let mut text = String::new();
    for (number, line) in (first..).zip(lines) {
        writeln!(text, "{number}\t{line}")?;
    }
    if cut {
        writeln!(text, "[Line {first} is too long to show whole.]")?;
    }
    if let Some(next) = next {
        write!(text, "[More lines. Continue with offset {next}.]")?;
    }
    Ok(text)
}

/// The `pages` a web search found.
fn pages(pages: &[Page]) -> String {
    if pages.is_empty() {
        return "Nothing found.".into();
    }
    let pages = pages.iter().map(|page| {
        let Page {
            url,
            title,
            excerpt,
        } = page;
        format!("# {title}\n{url}\n\n{excerpt}")
    });
    pages.collect::<Vec<_>>().join("\n\n---\n\n")
}

fn fetched(url: &str, text: &str, next: Option<usize>) -> String {
    let text = if text.trim().is_empty() {
        "[There is no text here. The page may need its scripts to run.]"
    } else {
        text
    };
    let next = next.map(|next| format!("\n[There is more. Continue with offset {next}.]"));
    format!("{url}\n\n{text}{}", next.unwrap_or_default())
}

/// What the agent whose call did `output` is told.
///
/// # Errors
/// If the call ran a command that failed, with the same.
pub(crate) fn output(output: &Output) -> Result<String> {
    Ok(match output {
        Output::Read {
            first,
            lines,
            cut,
            next,
        } => read(*first, lines, *cut, *next)?,
        Output::Written { path, .. } => format!("Wrote {path}."),
        Output::Edited { path, .. } => format!("Edited {path}."),
        Output::Files {
            paths,
            more,
            skipped,
        } => found(paths.iter().cloned(), *more, skipped.as_deref()),
        Output::Matches {
            matches,
            more,
            skipped,
        } => {
            let rows = matches.iter();
            let rows = rows.map(|found| format!("{}:{}:{}", found.path, found.line, found.text));
            self::found(rows, *more, skipped.as_deref())
        }
        Output::Viewed { path, .. } => format!("The image {path} is attached."),
        Output::Shown { .. } => "The user can see it now.".into(),
        Output::Pages { pages } => self::pages(pages),
        Output::Fetched { url, text, next } => fetched(url, text, *next),
        Output::Ran {
            process: info,
            printed,
        } => {
            let state = state(&info.state);
            let ProcessState::Ended { exit, .. } = info.state else {
                let text = process(&info.id, &state, printed);
                return Ok(format!("{text}\n[A message tells you when it ends.]"));
            };
            let newline = if printed.is_empty() || printed.ends_with('\n') {
                ""
            } else {
                "\n"
            };
            let text = format!("{printed}{newline}[{state}]");
            if exit != ChildExit::Code(0) {
                bail!(text);
            }
            text
        }
        Output::Checked {
            process: info,
            printed,
        } => process(&info.id, &state(&info.state), printed),
        Output::Commands { processes } => {
            let lines: Vec<_> = processes.iter().map(listed).collect();
            lines.join("\n")
        }
        Output::Sent { .. } => "Done.".into(),
        Output::Stopping { .. } => "Stopping it. A message tells you when it ends.".into(),
        Output::Scheduled { job } => format!(
            "Created job {}. It next runs at {}. What it prints will arrive as a message.",
            job.id,
            local(job.next)
        ),
        Output::Jobs { jobs } if jobs.is_empty() => "You have no jobs.".into(),
        Output::Jobs { jobs } => jobs.iter().map(scheduled).collect::<Vec<_>>().join("\n"),
        Output::Unscheduled { .. } => "Deleted it.".into(),
        Output::Moved { directory } => format!("Your working directory is now {directory}."),
        Output::Started { session } => {
            format!("Started session {session}. Its answers will arrive as a message.")
        }
    })
}

#[test]
fn the_agent_hears_what_it_got_and_what_is_missing() {
    let told = |output| self::output(&output).unwrap();
    let read = |lines: &[&str], cut, next| Output::Read {
        first: 2,
        lines: lines.iter().copied().map(Into::into).collect(),
        cut,
        next,
    };
    assert_eq!(told(read(&["red", ""], false, None)), "2\tred\n3\t\n");
    assert_eq!(
        told(read(&["re"], true, Some(3))),
        "2\tre\n[Line 2 is too long to show whole.]\n[More lines. Continue with offset 3.]"
    );
    assert_eq!(told(read(&[], false, None)), "[The file is empty.]");

    let files = |paths: &[&str], more, skipped: Option<&str>| Output::Files {
        paths: paths.iter().copied().map(Into::into).collect(),
        more,
        skipped: skipped.map(Into::into),
    };
    assert_eq!(told(files(&["a", "b"], false, None)), "a\nb\n");
    assert_eq!(
        told(files(&["a"], true, Some("b: closed"))),
        "a\n[Not everything was searched: b: closed]\n\
         [There is more. Narrow the search with a path or glob.]\n"
    );
    assert!(told(files(&[], false, None)).starts_with("Nothing matches."));
    let matches = Output::Matches {
        matches: vec![ox_protocol::Match {
            path: "a".into(),
            line: 7,
            text: "red".into(),
        }],
        more: false,
        skipped: None,
    };
    assert_eq!(told(matches), "a:7:red\n");

    let page = |url: &str| Page {
        url: url.into(),
        title: "Red".into(),
        excerpt: "It is red.".into(),
    };
    let pages = vec![page("https://a.example/"), page("https://b.example/")];
    assert_eq!(
        told(Output::Pages { pages }),
        "# Red\nhttps://a.example/\n\nIt is red.\n\n---\n\n\
         # Red\nhttps://b.example/\n\nIt is red."
    );
    let fetched = |text: &str, next| Output::Fetched {
        url: "https://a.example/".into(),
        text: text.into(),
        next,
    };
    assert_eq!(
        told(fetched("red\n", Some(4))),
        "https://a.example/\n\nred\n\n[There is more. Continue with offset 4.]"
    );
    assert!(told(fetched("\n", None)).contains("no text"));
}
