mod native;

use std::path::Path;
use std::sync::atomic::{AtomicI64, Ordering};

use ox_harness::{Change, ImageType, ToolServer, Usage, UsageLimit};
use ox_protocol::{ApprovalMode, FoundItem, Output, ResponseBody, Span};
use serde_json::{Value, json};

use native::{begin, finish, ready, start_with, took, working};

use super::pending::Pending;
use super::session::{Item, Outcome, Outputs, ToolStatus, rows};
use super::*;

pub(super) fn tools() -> ToolServer {
    ToolServer {
        program: "/bin/oxd".into(),
        args: ["mcp", "/state/oxd.sock", "1", "token"]
            .map(Into::into)
            .into(),
        instructions: "You are session 1.".into(),
    }
}

pub(super) fn holding(agent: Agent, settings: Vec<Setting>) -> Conversation {
    Conversation {
        session: Session::new(
            None,
            settings,
            Pending::default(),
            None,
            Vec::new(),
            Vec::new(),
        ),
        agent,
    }
}

fn from_user<I>(text: &str) -> Message<I> {
    Message {
        from: Author::User,
        text: text.into(),
        images: Vec::new(),
        skill: None,
    }
}

pub(super) fn user(text: &str) -> Item {
    Item::Message(from_user(text))
}

/// Have `c` deliver what waits, none of which has an image.
pub(super) fn deliver(c: &mut Conversation) -> Option<Command> {
    c.deliver(|image| anyhow::bail!("no image {image}"))
        .unwrap()
}

/// Save `text` for the agent and return the command that gives it to the agent, if it can take it.
pub(super) fn send(c: &mut Conversation, text: &str) -> Option<Command> {
    wait(c, from_user(text));
    deliver(c)
}

/// Save `message` for the agent.
fn wait(c: &mut Conversation, message: Message) {
    static ID: AtomicI64 = AtomicI64::new(1);
    let mut waiting = c.session.waiting().to_vec();
    waiting.push(Prompt {
        id: ID.fetch_add(1, Ordering::Relaxed),
        message,
        queued: false,
    });
    c.session.wait(waiting);
}

fn queued(c: &Conversation) -> Vec<&str> {
    c.session
        .waiting()
        .iter()
        .map(|p| &*p.message.text)
        .collect()
}

fn written(command: Command) -> Value {
    let Command::Write(bytes) = command else {
        panic!("unexpected Stop")
    };
    assert!(bytes.ends_with(b"\n"));
    serde_json::from_slice(&bytes).unwrap()
}

fn text(text: &str, complete: bool) -> Item {
    Item::Text {
        text: text.into(),
        complete,
        thinking: false,
    }
}

fn read_call(status: ToolStatus) -> Item {
    Item::Tool {
        id: "a".into(),
        name: "read".into(),
        arguments: json!({"path":"file.txt"}),
        status,
        result: vec![],
    }
}

#[test]
fn an_end_is_final_even_if_replies_arrive_before_exit() {
    let mut interrupted = working();
    interrupted.interrupt(1).unwrap();
    for mut c in [start_with(Vec::new()).0, ready(), working(), interrupted] {
        assert_eq!(c.park(), Some(Command::Stop));
        assert!(matches!(c.session.state, State::Stopping { .. }));
        finish(&mut c);
        assert_eq!(send(&mut c, "no"), None);
        assert_eq!(c.interrupt(1), None);
        c.exited(ChildExit::Code(0));
        assert_eq!(c.session.state, State::Stopped(Stop::Parked));
        assert_eq!(send(&mut c, "no"), None);
        assert_eq!(c.park(), None);
    }
}

#[test]
fn only_the_users_stop_pauses_a_session() {
    let mut stopped = working().session;
    assert!(stopped.interrupt(1));
    assert!(stopped.unsaved().paused);
    let mut parked = ready().session;
    assert!(parked.park());
    assert!(!parked.unsaved().paused);
}

fn startup() -> Change {
    Change::Ready(Vec::new())
}

#[test]
fn session_needs_no_prompt_echo_final_copy_or_control_reply() {
    let [one, two] = [(1, "one"), (2, "two")].map(|(id, text)| Prompt {
        id,
        message: from_user(text),
        queued: false,
    });
    let mut s = Session::new(
        None,
        Vec::new(),
        Pending::default(),
        None,
        Vec::new(),
        vec![one.clone(), two],
    );
    assert_eq!(s.prompt(), None);
    s.apply(startup()).unwrap();
    assert_eq!(s.prompt(), Some(one));
    assert_eq!(s.prompt(), None);
    assert_eq!(s.items, [user("one")]);
    assert!(s.interrupt(1));
    assert!(!s.interrupt(1));
    s.apply(Change::Finish(Outcome::Interrupted)).unwrap();
    assert_eq!(s.prompt(), None);
    s.apply(Change::Begin).unwrap();
    assert_eq!(s.state, State::Working(2));
    assert!(!s.interrupt(1));
    s.apply(Change::Add(text("ans", false))).unwrap();
    s.apply(Change::Append(2, "wer".into())).unwrap();
    s.apply(Change::CompleteText(2)).unwrap();
    s.apply(Change::Add(read_call(ToolStatus::Pending)))
        .unwrap();
    s.apply(Change::Finish(Outcome::Completed)).unwrap();
    assert_eq!(s.items[2], text("answer", true));
    assert_eq!(s.items[3], read_call(ToolStatus::NotRun));
    assert_eq!(s.state, State::Ready);
    s.apply(Change::Begin).unwrap();
    assert_eq!(s.state, State::Working(3));
    assert_eq!(s.items.len(), 5);
    s.apply(Change::Add(read_call(ToolStatus::Pending)))
        .unwrap();
    let failed = Stop::Failed("broken pipe".into());
    s.closed(failed.clone());
    assert_eq!(s.state, State::Stopped(failed));
    assert_eq!(
        s.items[5..],
        [
            read_call(ToolStatus::Unknown),
            Item::Outcome(Outcome::Failed("broken pipe".into()))
        ]
    );
}

#[test]
fn corrected_text_supersedes_what_was_added_since_the_last_update() {
    let mut s = working().session;
    s.apply(Change::Add(text("wrong", false))).unwrap();
    s.publish();
    s.apply(Change::Append(1, " prefix".into())).unwrap();
    s.apply(Change::ReplaceText(1, "done".into())).unwrap();
    s.apply(Change::CompleteText(1)).unwrap();
    let replaced = ResponseBody::Item {
        prompt: None,
        position: 1,
        work: 1,
        item: text("done", true),
    };
    assert_eq!(s.updates().collect::<Vec<_>>(), [replaced]);
}

/// Adds a session without an agent for `message`, a child called `tests` if it has a `parent`.
fn create(store: &store::Store, parent: Option<i64>, message: &Message<ImageData>) -> i64 {
    let name = "tests".to_owned().try_into().unwrap();
    let id = store.reserve().unwrap();
    let new = store::NewSession {
        id,
        child: parent.map(|parent| (parent, &name)),
        directory: "/project",
        harness: "ox",
        mode: ApprovalMode::Yolo,
        state: State::Stopped(Stop::Parked),
        settings: &[],
        conversation: None,
        message,
    };
    store.create(&new).unwrap();
    id
}

fn save(store: &store::Store, id: i64, session: &mut Session) -> Option<i64> {
    let write = |session: &Session| store.save(id, session, Vec::new());
    session.save(write).unwrap()
}

#[test]
fn a_failed_save_leaves_a_report_for_the_next_which_gives_it_once() {
    let dir = tempfile::tempdir().unwrap();
    let (store, _) = store::Store::open(&dir.path().join("ox.db")).unwrap();
    let parent = create(&store, None, &from_user("delegate"));
    let child = create(&store, Some(parent), &from_session("project-1", "go"));
    let waiting = store.waiting(child).unwrap();
    let mut s = Session::new(
        Some(parent),
        Vec::new(),
        Pending::default(),
        None,
        Vec::new(),
        waiting,
    );
    s.apply(startup()).unwrap();
    s.prompt().unwrap();
    s.apply(Change::Finish(Outcome::Completed)).unwrap();
    s.save(|_| anyhow::bail!("disk full")).unwrap_err();
    assert_eq!(save(&store, child, &mut s), Some(parent));
    assert_eq!(save(&store, child, &mut s), None);
    assert_eq!(store.waiting(child).unwrap(), []);
    let reports: Vec<_> = (store.waiting(parent).unwrap().into_iter())
        .map(|prompt| prompt.message)
        .collect();
    assert_eq!(
        reports,
        [
            from_user("delegate"),
            from_session("tests", "Turn completed.")
        ]
    );
}

fn png() -> ImageData {
    ImageData {
        media_type: ImageType::Png,
        base64: "iVBORw0KGgo=".into(),
    }
}

/// A prompt or steer of an image and `text`, as written to the agent.
fn written_with_image(c: &mut Conversation, text: &str) -> Value {
    let image = Image {
        id: "a".into(),
        media_type: ImageType::Png,
    };
    let images = vec![image];
    wait(
        c,
        Message {
            images,
            ..from_user(text)
        },
    );
    let read = |id: &str| {
        assert_eq!(id, "a");
        Ok(png().base64)
    };
    written(c.deliver(read).unwrap().unwrap())
}

#[test]
fn every_harness_gets_a_messages_images() {
    let mut native = ready();
    let mut claude = claude_ready();
    let image = json!({"media_type":png().media_type, "base64":"iVBORw0KGgo="});
    let block = json!({"type":"image",
        "source":{"type":"base64", "media_type":"image/png", "data":"iVBORw0KGgo="}});
    // A prompt, then a steer.
    for message in ["/Prompt", "/Steer/1"] {
        let sent = written_with_image(&mut native, "look");
        let expected = json!({"text":"look", "images":[image]});
        assert_eq!(sent.pointer(message), Some(&expected));
        let sent = written_with_image(&mut claude, "look");
        let text = json!({"type":"text", "text":"look"});
        assert_eq!(sent["message"]["content"], json!([block, text]));
    }
    // Claude refuses a blank text block.
    let sent = written_with_image(&mut claude, " ");
    assert_eq!(sent["message"]["content"], json!([block]));
}

#[test]
fn an_image_lasts_as_long_as_its_message() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("ox.db");
    let (store, _) = store::Store::open(&path).unwrap();
    let message = |text| Message {
        images: vec![png()],
        ..from_user(text)
    };
    let id = create(&store, None, &message(""));
    for text in ["withdrawn", "dropped"] {
        store.enqueue(id, &message(text), false).unwrap();
    }
    let waiting = store.waiting(id).unwrap();
    let images: Vec<_> = (waiting.iter())
        .map(|prompt| prompt.message.images[0].id.clone())
        .collect();
    let mut s = Session::new(
        None,
        Vec::new(),
        Pending::default(),
        None,
        Vec::new(),
        waiting.clone(),
    );
    s.apply(startup()).unwrap();
    s.prompt().unwrap();
    save(&store, id, &mut s);
    store.withdraw(id, waiting[1].id, false).unwrap();
    assert_eq!(store.image(&images[2]).unwrap(), png().base64);
    assert!(s.interrupt(1));
    save(&store, id, &mut s);
    drop(store);
    let (store, _) = store::Store::open(&path).unwrap();
    assert_eq!(store.image(&images[0]).unwrap(), png().base64);
    store.image(&images[1]).unwrap_err();
    store.image(&images[2]).unwrap_err();
}

#[test]
fn a_search_finds_the_newest_message_of_each_session_no_other_started() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("ox.db");
    let (store, _) = store::Store::open(&path).unwrap();
    let old = create(&store, None, &from_user("first"));
    let child = create(&store, Some(old), &from_session("project-1", "first"));
    let new = create(&store, None, &from_user("second"));
    let message = |from| {
        Item::Message(Message {
            from,
            ..from_user("the sidebar shakes")
        })
    };
    let thought = Item::Text {
        text: "the sidebar shakes".into(),
        complete: true,
        thinking: true,
    };
    let call = Item::Tool {
        id: "a".into(),
        name: "sidebar shakes".into(),
        arguments: json!({}),
        status: ToolStatus::Succeeded,
        result: vec![],
    };
    let hidden = [thought, call, message(Author::Ox)];
    let said = [
        (old, vec![message(Author::User), text("The sidebar.", true)]),
        (child, vec![message(Author::User)]),
        (
            new,
            vec![
                message(Author::User),
                message(Author::Session("tests".into())),
            ],
        ),
    ];
    let db = rusqlite::Connection::open(&path).unwrap();
    for (id, items) in said {
        for (position, item) in items.iter().chain(&hidden).enumerate() {
            let body = serde_json::to_string(item).unwrap();
            let row = (id, i64::try_from(position).unwrap(), body);
            db.execute("INSERT INTO items VALUES (?, ?, ?)", row)
                .unwrap();
        }
    }
    let passage = |session, position, user| ox_protocol::Passage {
        session,
        position,
        user,
        excerpt: "the sidebar shakes".into(),
    };
    assert_eq!(
        store.search("SHAKES side").unwrap(),
        [passage(new, 1, false), passage(old, 0, true)]
    );
    assert_eq!(store.search(" ").unwrap(), []);
}

#[test]
fn a_find_counts_the_phrase_in_each_message_of_one_session() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("ox.db");
    let (store, _) = store::Store::open(&path).unwrap();
    let session = create(&store, None, &from_user("first"));
    let other = create(&store, None, &from_user("second"));
    let message = |from, text| {
        Item::Message(Message {
            from,
            ..from_user(text)
        })
    };
    let thought = Item::Text {
        text: "red fox".into(),
        complete: true,
        thinking: true,
    };
    let items = [
        message(Author::User, "A **red** fox, a Red  Fox and a fox red."),
        text("A **red** fox.\n\n- a red\n  fox\n- red\n- fox", true),
        message(Author::Session("tests".into()), "A `red` fox."),
        message(Author::Ox, "red fox"),
        thought,
    ];
    let db = rusqlite::Connection::open(&path).unwrap();
    for id in [session, other] {
        for (position, item) in (0..).zip(&items) {
            let body = serde_json::to_string(item).unwrap();
            db.execute("INSERT INTO items VALUES (?, ?, ?)", (id, position, body))
                .unwrap();
        }
    }
    let found = |position, count| FoundItem { position, count };
    assert_eq!(
        store.find(session, " red fox ").unwrap(),
        [found(2, 1), found(1, 2), found(0, 1)]
    );
    assert_eq!(store.find(session, " ").unwrap(), []);
}

#[test]
fn queued_prompts_begin_a_turn_each_after_any_other_message() {
    let queue = [("one", true), ("two", true), ("steer", false)];
    let waiting = (1..).zip(queue).map(|(id, (text, queued))| Prompt {
        id,
        message: from_user(text),
        queued,
    });
    let mut s = Session::new(
        None,
        Vec::new(),
        Pending::default(),
        None,
        Vec::new(),
        waiting.collect(),
    );
    s.apply(startup()).unwrap();
    for text in ["steer", "one", "two"] {
        assert_eq!(s.prompt().unwrap().message, from_user(text));
        assert_eq!(s.steer(), None);
        s.apply(Change::Finish(Outcome::Completed)).unwrap();
    }
    assert_eq!(s.prompt(), None);
}

#[test]
fn failed_work_holds_the_queue_until_later_work_succeeds() {
    let prompt = |id, text, queued| Prompt {
        id,
        message: from_user(text),
        queued,
    };
    let queued = prompt(2, "queued", true);
    let mut s = Session::new(
        None,
        Vec::new(),
        Pending::default(),
        None,
        Vec::new(),
        vec![prompt(1, "first", false), queued.clone()],
    );
    s.apply(startup()).unwrap();
    s.prompt().unwrap();
    s.apply(Change::Finish(Outcome::Failed("limit".into())))
        .unwrap();
    assert_eq!(s.prompt(), None);

    let next = prompt(3, "next", false);
    s.wait(vec![queued.clone(), next.clone()]);
    assert_eq!(s.prompt(), Some(next));
    s.apply(Change::Finish(Outcome::Completed)).unwrap();
    assert_eq!(s.prompt(), Some(queued));
}

#[test]
fn only_a_queued_prompt_can_change_and_it_keeps_its_place() {
    let dir = tempfile::tempdir().unwrap();
    let (store, _) = store::Store::open(&dir.path().join("ox.db")).unwrap();
    let look = |text| Message {
        images: vec![png()],
        ..from_user(text)
    };
    let id = create(&store, None, &from_user("first"));
    let other = create(&store, None, &from_user("other"));
    let steer = store.waiting(id).unwrap()[0].id;
    let [one, two] = ["one", "two"].map(|text| store.enqueue(id, &look(text), true).unwrap().0);
    let image = |index: usize| {
        store.waiting(id).unwrap()[index].message.images[0]
            .id
            .clone()
    };
    let [old, kept] = [1, 2].map(image);

    store.edit(id, one, &look("uno")).unwrap();
    let waiting = store.waiting(id).unwrap();
    let texts: Vec<_> = waiting.iter().map(|p| &*p.message.text).collect();
    assert_eq!(texts, ["first", "uno", "two"]);
    assert_eq!(store.image(&image(1)).unwrap(), png().base64);
    store.image(&old).unwrap_err();

    store.remove(id, two).unwrap();
    store.image(&kept).unwrap_err();
    for (session, prompt) in [(id, steer), (id, two), (other, one)] {
        store.edit(session, prompt, &from_user("late")).unwrap_err();
        store.remove(session, prompt).unwrap_err();
    }
    assert_eq!(store.waiting(id).unwrap(), waiting[..2]);
}

#[test]
fn the_first_prompt_with_text_titles_a_session_at_once_and_once_reopened() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("ox.db");
    let (store, _) = store::Store::open(&path).unwrap();
    let look = Message {
        images: vec![png()],
        ..from_user("")
    };
    let id = create(&store, None, &look);
    let mut s = Session::new(
        None,
        Vec::new(),
        Pending::default(),
        None,
        Vec::new(),
        store.waiting(id).unwrap(),
    );
    s.apply(startup()).unwrap();
    s.prompt().unwrap();
    save(&store, id, &mut s);
    assert_eq!(store.summaries().unwrap()[&id].title, "");

    for text in ["Look closer", "And again"] {
        store.enqueue(id, &from_user(text), false).unwrap();
    }
    s.wait(store.waiting(id).unwrap());
    s.publish();
    let before = s.shown();
    let [first, second] = [(); 2].map(|()| s.steer().unwrap());
    s.apply(Change::Taken(first.id)).unwrap();
    // So the change is published.
    assert!(s.shown() != before);
    s.apply(Change::Taken(second.id)).unwrap();
    let taken: Vec<_> = s
        .updates()
        .filter_map(|update| match update {
            ResponseBody::Item { prompt, .. } => prompt,
            _ => None,
        })
        .collect();
    assert_eq!(taken, [first.id, second.id]);
    save(&store, id, &mut s);
    let mut info = store.summaries().unwrap().remove(&id).unwrap();
    assert_eq!(info.title, "Look closer");
    info.title.clear();
    s.summarize(&mut info);
    assert_eq!(info.title, "Look closer");
}

#[test]
fn how_full_the_context_is_outlasts_the_agent_but_not_a_change_of_model() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("ox.db");
    let (store, _) = store::Store::open(&path).unwrap();
    let id = create(&store, None, &from_user("hi"));
    let mut s = working().session;
    let before = s.shown();
    s.apply(Change::Context(Some(42))).unwrap();
    // So the change is published.
    assert!(s.shown() != before);
    save(&store, id, &mut s);
    let (store, _) = store::Store::open(&path).unwrap();
    assert_eq!(store.summaries().unwrap()[&id].context, Some(42));
    let stopped = store.load(id).unwrap();
    assert_eq!(stopped.context, Some(42));

    let (mut c, _) = start_with(stopped.setup.settings);
    c.session.context = stopped.context;
    begin(&mut c);
    assert_eq!(c.session.context, Some(42));
    choose(&mut c, "model", "reflect").unwrap();
    took(&mut c);
    assert_eq!(c.session.context, None);
    c.session.apply(Change::Context(Some(7))).unwrap();
    choose(&mut c, "effort", "high").unwrap();
    took(&mut c);
    assert_eq!(c.session.context, Some(7));
}

#[test]
fn only_a_success_with_its_own_output_drops_the_agents_copy() {
    let output = Output::Read {
        first: 1,
        lines: vec!["hello".into()],
        cut: false,
        next: None,
    };
    for (status, recorded, empty) in [
        (ToolStatus::Succeeded, Some(2), true),
        (ToolStatus::Succeeded, None, false),
        (ToolStatus::Failed, Some(2), false),
        (ToolStatus::Succeeded, Some(1), false),
    ] {
        let mut c = working();
        finish(&mut c);
        send(&mut c, "again").unwrap();
        let s = &mut c.session;
        let index = s.items.len();
        s.apply(Change::Add(read_call(ToolStatus::Running)))
            .unwrap();
        if let Some(work) = recorded {
            s.called(work, "a".into(), output.clone());
        }
        let text = vec![json!({"type":"text", "text":"the agent's copy"})];
        s.apply(Change::ToolFinished(index, status, text.clone()))
            .unwrap();
        let Item::Tool { result, .. } = &s.items[index] else {
            panic!("expected a call")
        };
        assert_eq!(*result, if empty { Vec::new() } else { text });
        if let Some(work) = recorded {
            assert_eq!(s.outputs[&(work, "a".into())], output);
        }
    }
}

#[test]
fn spans_give_each_item_and_output_once_and_the_newest_a_call_without_an_item() {
    let items = [
        user("first"),
        read_call(ToolStatus::Succeeded),
        Item::Outcome(Outcome::Completed),
        user("second"),
        read_call(ToolStatus::Succeeded),
    ];
    let Item::Tool { id, .. } = &items[1] else {
        panic!("expected a call")
    };
    let output = |directory: &str| Output::Moved {
        directory: directory.into(),
    };
    // Both turns use the same ID.
    let outputs = Outputs::from([
        ((1, id.clone()), output("/one")),
        ((2, id.clone()), output("/two")),
        ((2, "to come".into()), output("/three")),
    ]);
    // The position and work of each item, and the work and ID of each output.
    let shown = |span| {
        let (mut shown, mut did) = (Vec::new(), Vec::new());
        for row in rows(&items, &outputs, span) {
            match row {
                ResponseBody::Item {
                    position,
                    work,
                    item,
                    prompt: None,
                } => {
                    assert_eq!(item, items[position]);
                    shown.push((position, work));
                }
                ResponseBody::Called { work, call, output } => {
                    assert_eq!(output, outputs[&(work, call.clone())]);
                    did.push((work, call));
                }
                row => panic!("unexpected {row:?}"),
            }
        }
        (shown, did)
    };
    let earlier = |before, count| shown(Span::Earlier { before, count });
    let newest = shown(Span::Newest(Some(2)));
    assert_eq!(newest.0, [(3, 2), (4, 2)]);
    assert_eq!(newest.1, [(2, id.clone()), (2, "to come".into())]);
    let before = earlier(3, 2);
    assert_eq!(before.0, [(1, 1), (2, 1)]);
    assert!(before.1.contains(&(1, id.clone())));
    assert!(!before.1.contains(&(2, id.clone())));
    assert_eq!(earlier(1, 2).0, [(0, 1)]);
    assert_eq!(shown(Span::Newest(None)).0.len(), items.len());
}

#[test]
fn reopen_keeps_a_requested_call_as_unknown_and_an_untaken_steer() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("ox.db");
    let id = {
        let (store, _) = store::Store::open(&path).unwrap();
        let id = create(&store, None, &from_user("first"));
        for text in ["second", "third"] {
            store.enqueue(id, &from_user(text), false).unwrap();
        }
        let mut s = Session::new(
            None,
            Vec::new(),
            Pending::default(),
            None,
            Vec::new(),
            store.waiting(id).unwrap(),
        );
        s.apply(startup()).unwrap();
        s.prompt().unwrap();
        s.apply(Change::Finish(Outcome::Completed)).unwrap();
        s.prompt().unwrap();
        s.steer().unwrap();
        s.apply(Change::Add(read_call(ToolStatus::Pending)))
            .unwrap();
        save(&store, id, &mut s);
        id
    };
    let (store, resume) = store::Store::open(&path).unwrap();
    assert_eq!(resume, [id]);
    let summary = &store.summaries().unwrap()[&id];
    assert_eq!(summary.harness, "ox");
    assert_eq!(
        summary.state,
        ox_protocol::SessionState::Stopped(Stop::Interrupted)
    );
    let expected = [
        (1, user("first")),
        (1, Item::Outcome(Outcome::Completed)),
        (2, user("second")),
        (2, read_call(ToolStatus::Unknown)),
        (2, Item::Outcome(Outcome::Interrupted)),
    ];
    assert_eq!(
        store.history(id, Span::Newest(None)).unwrap(),
        expected
            .into_iter()
            .enumerate()
            .map(|(position, (work, item))| ox_protocol::ResponseBody::Item {
                position,
                work,
                item,
                prompt: None
            })
            .chain([ox_protocol::ResponseBody::Waiting {
                prompts: vec![
                    Prompt {
                        id: -1,
                        message: Message {
                            from: Author::Ox,
                            text: "Ox restarted during your work. Continue where you left off."
                                .into(),
                            images: Vec::new(),
                            skill: None,
                        },
                        queued: false,
                    },
                    Prompt {
                        id: 3,
                        message: from_user("third"),
                        queued: false,
                    },
                ],
            }])
            .collect::<Vec<_>>()
    );
}

#[test]
fn reopen_leaves_a_failed_session_until_a_child_reports() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("ox.db");
    let (store, _) = store::Store::open(&path).unwrap();
    let id = create(&store, None, &from_user("old"));
    let unread = || store.setup(id).unwrap().unread;
    for stop in [
        Stop::Failed("no login".into()),
        Stop::Exited(ChildExit::Code(1)),
    ] {
        let before = unread();
        let mut s = Session::new(
            None,
            Vec::new(),
            Pending::default(),
            before.clone(),
            Vec::new(),
            store.waiting(id).unwrap(),
        );
        s.closed(stop);
        assert!(s.left(store.waiting(id).unwrap()));
        save(&store, id, &mut s);
        // Saved with the failure, as nothing else tells the user after a restart, and new to
        // one who has yet to see the last.
        assert!(unread().is_some() && unread() != before);
        let (_, resume) = store::Store::open(&path).unwrap();
        assert_eq!(resume, [] as [i64; 0]);
    }
    assert_eq!(store.waiting(id).unwrap().len(), 1);
    let child = create(&store, Some(id), &from_session("project-1", "go"));
    let mut s = Session::new(
        Some(id),
        Vec::new(),
        Pending::default(),
        None,
        Vec::new(),
        store.waiting(child).unwrap(),
    );
    s.closed(Stop::Failed("no login".into()));
    assert!(s.left(store.waiting(child).unwrap()));
    assert_eq!(save(&store, child, &mut s), Some(id));
    let (_, resume) = store::Store::open(&path).unwrap();
    assert_eq!(resume, [id]);
}

fn from_session<I>(name: &str, text: &str) -> Message<I> {
    Message {
        from: Author::Session(name.into()),
        text: text.into(),
        images: Vec::new(),
        skill: None,
    }
}

#[test]
fn a_report_carries_the_answers_of_a_turn_without_the_user() {
    let asked = Item::Message(from_session("parent", "go"));
    let continued = Item::Message(Message {
        from: Author::Ox,
        text: "continue".into(),
        images: Vec::new(),
        skill: None,
    });
    let thought = Item::Text {
        text: "hm".into(),
        thinking: true,
        complete: true,
    };
    let ended = |outcome| Item::Outcome(outcome);
    let failed = || ended(Outcome::Failed("raw error".into()));
    let report = |items: &[Item]| super::session::report(items, &[]);
    let earlier = [asked.clone(), text("old", true), ended(Outcome::Completed)];
    let turn = [asked.clone(), text("a", true), thought, text("b", true)];
    let with = |last| [&earlier[..], &turn, &[text("cut", false), last]].concat();
    assert_eq!(
        report(&with(ended(Outcome::Completed))).unwrap(),
        "Turn completed.\n\na\n\nb"
    );
    assert_eq!(
        report(&with(failed())).unwrap(),
        "Turn failed: raw error\n\na\n\nb"
    );
    // The user's part of a turn is not the parent's, nor is any other turn of the user's.
    let shared = [asked.clone(), text("a", true), user("me"), failed()];
    assert_eq!(
        report(&shared).unwrap(),
        "Turn ended. The user took part, so the answer went to them."
    );
    assert_eq!(report(&[user("me"), text("a", true), failed()]), None);
    // A restart splits a turn, which stays one turn to the parent.
    let split = |by: Item| {
        report(&[
            by,
            text("a", true),
            ended(Outcome::Interrupted),
            continued.clone(),
            text("b", true),
            ended(Outcome::Completed),
        ])
    };
    assert_eq!(split(asked.clone()).unwrap(), "Turn completed.\n\na\n\nb");
    assert_eq!(split(user("me")), None);
}

#[test]
fn a_report_waits_for_the_ends_of_the_parents_commands_and_carries_all_since_the_last() {
    let asked = || Item::Message(from_session("parent", "go"));
    // Word that a command the turn numbered `work` started has ended.
    let heard = |work| {
        Item::Message(Message {
            from: Author::Command {
                work,
                description: "Build".into(),
                process: "p".into(),
                exit: ChildExit::Code(0),
                stopped: false,
            },
            text: "built".into(),
            images: Vec::new(),
            skill: None,
        })
    };
    let turn = |by, answer, outcome| vec![by, text(answer, true), Item::Outcome(outcome)];
    let done = |by, answer| turn(by, answer, Outcome::Completed);
    let report =
        |turns: &[Vec<Item>], awaited: &[usize]| super::session::report(&turns.concat(), awaited);
    let first = || done(asked(), "a");
    assert_eq!(report(&[first()], &[1]), None);
    let all = "Turn completed.\n\na\n\nb";
    let second = [first(), done(heard(1), "b")];
    assert_eq!(report(&second, &[]).unwrap(), all);
    assert_eq!(report(&second, &[1]), None);
    // What was told is not told again.
    let [one, two] = second;
    let third = [one, two, done(asked(), "c")];
    assert_eq!(report(&third, &[]).unwrap(), "Turn completed.\n\nc");
    // A failure doesn't wait, nor does what came before it.
    let failed = [first(), turn(asked(), "b", Outcome::Failed("raw".into()))];
    let told = report(&failed, &[1]);
    assert_eq!(told.unwrap(), "Turn failed: raw\n\na\n\nb");
    let after = [&failed[..], &[done(heard(1), "c")]].concat();
    assert_eq!(report(&after, &[]).unwrap(), "Turn completed.\n\nc");

    // The user's turns and commands are their own, whenever they come.
    let between = [first(), done(user("me"), "x"), done(heard(1), "b")];
    assert_eq!(report(&between[..2], &[1]), None);
    assert_eq!(report(&between, &[]).unwrap(), all);
    let theirs = [done(user("me"), "x"), first()];
    assert_eq!(report(&theirs, &[1]).unwrap(), "Turn completed.\n\na");
    let theirs = [done(user("me"), "x"), first(), done(heard(1), "y")];
    assert_eq!(report(&theirs, &[]), None);
    // If they join, the parent still gets what it was yet to hear.
    let joined = [first(), [vec![heard(1)], done(user("me"), "x")].concat()];
    assert_eq!(
        report(&joined, &[]).unwrap(),
        "Turn ended. The user took part, so the answer went to them.\n\na"
    );
}

#[test]
fn a_turn_the_user_stopped_stays_read_once_they_prompt_again() {
    let waiting = |id| {
        let message = from_user("go");
        vec![Prompt {
            id,
            message,
            queued: false,
        }]
    };
    let settings = Vec::new();
    let items = Vec::new();
    let mut s = Session::new(None, settings, Pending::default(), None, items, waiting(1));
    s.apply(startup()).unwrap();
    s.prompt().unwrap();
    assert!(s.interrupt(1));
    s.wait(waiting(2));
    s.apply(Change::Finish(Outcome::Interrupted)).unwrap();
    assert_eq!(s.unread(), None);
    s.prompt().unwrap();
    s.apply(Change::Finish(Outcome::Completed)).unwrap();
    assert!(s.unread().is_some());
}

#[test]
fn a_turn_is_unread_if_it_answers_the_user_fails_them_or_its_agent_says_so() {
    // Whether a turn on `message` that `during` acts in leaves the session unread.
    let turn = |parent, message, during: fn(&mut Session), outcome| {
        let waiting = vec![Prompt {
            id: 1,
            message,
            queued: false,
        }];
        let settings = Vec::new();
        let items = Vec::new();
        let mut s = Session::new(parent, settings, Pending::default(), None, items, waiting);
        s.apply(startup()).unwrap();
        s.notify().unwrap_err();
        s.prompt().unwrap();
        during(&mut s);
        s.apply(Change::Finish(outcome)).unwrap();
        s.unread().is_some()
    };
    let nothing: fn(&mut Session) = |_| ();
    let notify: fn(&mut Session) = |s| s.notify().unwrap();
    let failed = || Outcome::Failed("overloaded".into());
    let child = || from_session("tests", "Turn completed.");
    assert!(turn(None, from_user("go"), nothing, Outcome::Completed));
    assert!(!turn(None, child(), nothing, Outcome::Completed));
    assert!(turn(None, child(), notify, Outcome::Completed));
    assert!(turn(None, child(), nothing, failed()));
    // The user knows of a turn they stopped.
    let interrupt: fn(&mut Session) = |s| assert!(s.interrupt(1));
    let interrupted = Outcome::Interrupted;
    assert!(!turn(None, from_user("go"), interrupt, interrupted));

    // A child's turn is its parent's, unless the user takes part.
    let parent = || from_session("project-1", "go");
    let refused: fn(&mut Session) = |s| {
        s.notify().unwrap_err();
    };
    assert!(!turn(Some(1), parent(), refused, Outcome::Completed));
    assert!(!turn(Some(1), parent(), nothing, failed()));
    assert!(turn(Some(1), from_user("go"), notify, Outcome::Completed));
}

#[test]
fn a_pause_drops_the_users_prompts_and_holds_the_rest_across_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("ox.db");
    let (store, _) = store::Store::open(&path).unwrap();
    let [paused, parked] = [(); 2].map(|()| create(&store, None, &from_user("one")));
    let go = from_session("project-1", "go");
    let children = [paused, parked].map(|parent| create(&store, Some(parent), &go));
    let texts = |store: &store::Store, id| -> Vec<String> {
        let waiting = store.waiting(id).unwrap().into_iter();
        waiting.map(|prompt| prompt.message.text).collect()
    };
    let start = |id, parent| {
        let mut s = Session::new(
            parent,
            Vec::new(),
            Pending::default(),
            None,
            Vec::new(),
            store.waiting(id).unwrap(),
        );
        s.apply(startup()).unwrap();
        s
    };
    store.enqueue(paused, &from_user("two"), false).unwrap();
    store
        .enqueue(paused, &from_session("tests", "held"), false)
        .unwrap();
    let mut s = start(paused, None);
    s.prompt().unwrap();
    save(&store, paused, &mut s);
    assert!(s.interrupt(1));
    save(&store, paused, &mut s);
    s.closed(Stop::Parked);
    save(&store, paused, &mut s);
    assert_eq!(texts(&store, paused), [] as [&str; 0]);
    store
        .enqueue(paused, &from_session("tests", "refused"), false)
        .unwrap_err();
    // Each child of theirs ends its turn, and this oxd stops before waking either parent.
    let ends = [
        (parked, None),
        (children[0], Some(paused)),
        (children[1], Some(parked)),
    ];
    for (id, parent) in ends {
        let mut s = start(id, parent);
        s.prompt().unwrap();
        s.apply(Change::Finish(Outcome::Completed)).unwrap();
        s.closed(Stop::Parked);
        save(&store, id, &mut s);
    }
    drop(store);

    let (store, resume) = store::Store::open(&path).unwrap();
    assert_eq!(resume, [parked]);
    assert_eq!(texts(&store, parked), ["Turn completed."]);
    assert!(store.summaries().unwrap()[&paused].paused);
    store.enqueue(paused, &from_user("three"), false).unwrap();
    assert_eq!(texts(&store, paused), ["held", "Turn completed.", "three"]);
}

/// The ID and value of each setting.
fn values(settings: &[Setting]) -> Vec<(&str, &str)> {
    (settings.iter())
        .map(|s| (s.id.as_str(), s.value.as_str()))
        .collect()
}

/// The settings of Ox's agent on Reflect at high.
fn stored() -> Vec<Setting> {
    let mut c = ready();
    for (setting, value) in [("model", "reflect"), ("effort", "high")] {
        choose(&mut c, setting, value).unwrap();
        assert_eq!(took(&mut c), None);
    }
    c.session.settings
}

/// Has the agent refuse the setting it was asked for, for the reason `error`.
fn refuse(c: &mut Conversation, error: &str) {
    let refused = Change::Configured(Err(error.into()));
    c.session.apply(refused).unwrap();
}

#[test]
fn startup_applies_the_stored_values_the_agent_offers_in_order() {
    let (mut c, _) = start_with(stored());
    assert_eq!(asked(begin(&mut c)), on("reflect", "medium"));
    assert_eq!(c.session.state, State::Starting);
    // An agent that ends startup now leaves the stored values to apply next time.
    let stored_values = [("model", "reflect"), ("effort", "high")];
    assert_eq!(values(&c.session.settings), stored_values);
    assert_eq!(asked(took(&mut c)), on("reflect", "high"));
    assert_eq!(c.session.state, State::Starting);
    assert_eq!(took(&mut c), None);
    assert_eq!(c.session.state, State::Ready);
    assert_eq!(values(&c.session.settings), stored_values);

    // The agent refuses the stored model, and its own takes no effort.
    let (mut c, _) = start_with(stored());
    begin(&mut c).unwrap();
    refuse(&mut c, "Model not found");
    assert_eq!(c.session.state, State::Ready);
    assert_eq!(values(&c.session.settings), [("model", "fixture")]);
}

#[test]
fn startup_applies_the_model_before_the_effort_whatever_their_order() {
    let mut stored = stored();
    stored.reverse();
    let (mut c, _) = start_with(stored);
    assert_eq!(asked(begin(&mut c)), on("reflect", "medium"));
    assert_eq!(asked(took(&mut c)), on("reflect", "high"));
}

/// Choose `value` for `setting` and return what the agent is then sent.
pub(super) fn choose(c: &mut Conversation, setting: &str, value: &str) -> Option<Command> {
    c.session.choose(setting.into(), value.into()).unwrap();
    deliver(c)
}

/// The settings pending, and why one was refused.
pub(super) fn pending(c: &Conversation) -> (Vec<(&str, &str)>, Option<&str>) {
    let values = c.session.pending.values().iter();
    let values = values.map(|(id, value)| (&**id, &**value)).collect();
    (values, c.session.pending.refused.as_deref())
}

fn next() -> Prompt {
    Prompt {
        id: 7,
        message: from_user("next"),
        queued: false,
    }
}

/// What Ox's agent is told to run on `model` at `effort`.
fn on(model: &str, effort: &str) -> Value {
    json!({"Configure":{"model":model, "effort":effort}})
}

fn asked(command: Option<Command>) -> Value {
    written(command.unwrap())
}

#[test]
fn settings_chosen_during_work_apply_after_it_and_before_the_next_message() {
    let mut c = working();
    // The effort is one only Reflect takes.
    assert_eq!(choose(&mut c, "model", "reflect"), None);
    assert_eq!(choose(&mut c, "effort", "low"), None);
    assert_eq!(choose(&mut c, "effort", "high"), None);
    assert_eq!(values(&c.session.settings), [("model", "fixture")]);

    finish(&mut c);
    c.session.wait(vec![next()]);
    assert_eq!(asked(deliver(&mut c)), on("reflect", "medium"));
    assert_eq!(deliver(&mut c), None, "one change at a time");
    assert_eq!(took(&mut c), None);
    assert_eq!(asked(deliver(&mut c)), on("reflect", "high"));
    assert_eq!(deliver(&mut c), None);
    assert_eq!(took(&mut c), None);
    assert_eq!(pending(&c), (vec![], None));
    let settings = [("model", "reflect"), ("effort", "high")];
    assert_eq!(values(&c.session.settings), settings);
    assert_eq!(asked(deliver(&mut c))["Prompt"]["text"], "next");
}

#[test]
fn a_message_steers_the_turn_a_setting_was_chosen_in() {
    let mut c = working();
    assert_eq!(choose(&mut c, "model", "reflect"), None);
    assert_eq!(asked(send(&mut c, "now"))["Steer"][1]["text"], "now");
    assert_eq!(pending(&c).0, [("model", "reflect")]);
}

#[test]
fn the_latest_choice_wins_even_over_one_the_agent_is_applying() {
    let mut c = working();
    choose(&mut c, "model", "reflect");
    choose(&mut c, "model", "fixture");
    assert_eq!(pending(&c), (vec![], None), "the agent is on it");

    let mut c = ready();
    let first = choose(&mut c, "model", "reflect");
    assert_eq!(asked(first), on("reflect", "medium"));
    assert_eq!(choose(&mut c, "model", "fixture"), None);
    assert_eq!(pending(&c), (vec![("model", "fixture")], None));
    assert_eq!(took(&mut c), None);
    assert_eq!(asked(deliver(&mut c)), on("fixture", ""));
}

#[test]
fn an_answer_for_the_last_model_leaves_the_effort_chosen_for_the_next() {
    let mut c = ready();
    choose(&mut c, "model", "reflect").unwrap();
    assert_eq!(took(&mut c), None);
    let low = choose(&mut c, "effort", "low");
    assert_eq!(asked(low), on("reflect", "low"));
    assert_eq!(choose(&mut c, "model", "shallow"), None);
    assert_eq!(choose(&mut c, "effort", "low"), None);

    assert_eq!(took(&mut c), None);
    let next = vec![("effort", "low"), ("model", "shallow")];
    assert_eq!(pending(&c), (next, None));
    assert_eq!(asked(deliver(&mut c)), on("shallow", "low"));
    assert_eq!(took(&mut c), None);
    assert_eq!(pending(&c), (vec![], None));
}

#[test]
fn a_choice_the_agent_accepts_without_applying_is_refused() {
    let mut c = ready();
    choose(&mut c, "model", "reflect").unwrap();
    c.session.apply(Change::Configured(Ok(()))).unwrap();
    let refused = "the agent accepted reflect for model but didn’t apply it";
    assert_eq!(pending(&c), (vec![], Some(refused)));
}

#[test]
fn a_refused_choice_leaves_the_settings_and_says_why_until_the_next() {
    let mut c = working();
    choose(&mut c, "model", "reflect");
    choose(&mut c, "effort", "high");
    finish(&mut c);
    deliver(&mut c).unwrap();
    refuse(&mut c, "Model not found");
    // The effort was for the model refused.
    assert_eq!(pending(&c), (vec![], Some("Model not found")));
    assert_eq!(values(&c.session.settings), [("model", "fixture")]);
    c.session.wait(vec![next()]);
    assert_eq!(asked(deliver(&mut c))["Prompt"]["text"], "next");

    choose(&mut c, "model", "reflect");
    let reflect = || (vec![("model", "reflect")], None);
    assert_eq!(pending(&c), reflect());
    let unknown = c.session.choose("model".into(), "other".into());
    let unknown = unknown.unwrap_err().to_string();
    assert_eq!(unknown, "the agent doesn’t offer other for model");
    assert_eq!(pending(&c), reflect());
}

#[test]
fn settings_chosen_while_an_agent_starts_or_stops_are_kept() {
    let (mut c, _) = start_with(ready().session.settings);
    assert_eq!(choose(&mut c, "model", "reflect"), None);
    assert_eq!(begin(&mut c), None);
    assert_eq!(asked(deliver(&mut c)), on("reflect", "medium"));

    c.park().unwrap();
    assert_eq!(choose(&mut c, "model", "reflect"), None);
    c.exited(ChildExit::Code(0));
    assert_eq!(pending(&c).0, [("model", "reflect")]);
}

const CLAUDE: &str = include_str!("../../tests/fixtures/claude/2.1.351.jsonl");

fn start_claude() -> (Conversation, Command) {
    let (agent, launch) = Agent::start(
        Harness::Claude,
        1,
        None,
        Path::new("/claude"),
        &tools(),
        Some("Use skills."),
    );
    let skills = "--append-system-prompt=Use skills.";
    assert!(launch.args.iter().any(|arg| arg == skills));
    assert_eq!(
        launch.args.last().unwrap(),
        "--session-id=00000000-0000-4000-8000-000000000001"
    );
    assert_eq!(
        launch.env.last().unwrap(),
        &("CLAUDE_CONFIG_DIR".into(), Some("/claude".into()))
    );
    (holding(agent, Vec::new()), Command::Write(launch.first))
}

/// Claude's models: Opus, under two aliases, and Haiku, which takes no effort.
const CLAUDE_MODELS: &str = r#"{"type":"control_response","response":{"subtype":"success","request_id":"2","response":{"models":[
    {"value":"default","resolvedModel":"claude-opus-5-5","displayName":"Default (recommended)","supportsEffort":true,"supportedEffortLevels":["low","medium","high"]},
    {"value":"opus","resolvedModel":"claude-opus-5-5","displayName":"Opus","supportsEffort":true,"supportedEffortLevels":["low","medium","high"]},
    {"value":"haiku","resolvedModel":"claude-haiku-5-5","displayName":"Haiku","supportsEffort":false}]}}}"#;

/// Claude after the replies to its startup requests.
fn claude_ready() -> Conversation {
    let (mut c, _) = start_claude();
    let reply = CLAUDE.split_inclusive('\n').nth(1).unwrap();
    assert_eq!(c.feed(reply.as_bytes()), None);
    assert_eq!(c.session.state, State::Starting);
    let models = CLAUDE_MODELS.replace('\n', "");
    claude_event(&mut c, &models);
    assert_eq!(c.session.state, State::Ready);
    c
}

fn claude_working() -> Conversation {
    let mut c = claude_ready();
    send(&mut c, "slow").unwrap();
    c
}

#[test]
fn claude_recorded_read() {
    let mut lines = CLAUDE.split_inclusive('\n');
    let (_, start) = start_claude();
    let Command::Write(start) = start else {
        panic!("unexpected Stop")
    };
    let start: Vec<Value> = (start.trim_ascii_end().split(|&b| b == b'\n'))
        .map(|line| serde_json::from_slice(line).unwrap())
        .collect();
    assert_eq!(
        start,
        [
            serde_json::from_str::<Value>(lines.next().unwrap()).unwrap(),
            json!({"type":"control_request", "request_id":"2", "request":{"subtype":"initialize"}})
        ]
    );
    lines.next();
    let mut c = claude_ready();
    assert_eq!(
        values(&c.session.settings),
        [("model", "claude-opus-5-5"), ("effort", "medium")]
    );
    let prompt: Value = serde_json::from_str(lines.next().unwrap()).unwrap();
    let message = prompt["message"]["content"].as_str().unwrap();
    assert_eq!(written(send(&mut c, message).unwrap()), prompt);
    let mut requested = false;
    let mut fragments = Vec::new();
    for line in lines {
        assert_eq!(c.session.state, State::Working(1));
        let asks = line.contains(r#""type":"message_stop""#);
        assert_eq!(c.feed(line.as_bytes()).is_some(), asks);
        requested |= line.contains(r#""status":"requesting""#);
        assert_eq!(c.session.conversation.is_some(), requested);
        if line.contains(r#""type":"text_delta""#) {
            let Some(Item::Text { text, .. }) = c.session.items.last() else {
                panic!("no text")
            };
            fragments.push(text.clone());
        }
    }
    assert_eq!(
        fragments,
        ["Read", "Reading it.", "It s", "It says fixture contents."]
    );
    assert_eq!(
        c.session.items,
        [
            user(message),
            Item::Text {
                text: "Look first.".into(),
                complete: true,
                thinking: true,
            },
            text("Reading it.", true),
            Item::Tool {
                id: "toolu_fixture".into(),
                name: "Read".into(),
                arguments: json!({"file_path":"/project/file.txt"}),
                status: ToolStatus::Succeeded,
                result: vec![json!({"type":"text","text":"1\tfixture contents\n2\t"})],
            },
            text("It says fixture contents.", true),
            Item::Outcome(Outcome::Completed)
        ]
    );
    assert_eq!(c.session.state, State::Ready);
}

const CLAUDE_CALL: &str = r#"{"type":"assistant","message":{"id":"m","content":[{"type":"tool_use","id":"t","name":"Bash","input":{"command":"sleep 30"}}]}}"#;
const CLAUDE_IDLE: &str = r#"{"type":"system","subtype":"session_state_changed","state":"idle"}"#;

#[test]
fn claude_interrupt_leaves_a_stopped_call_unknown() {
    let mut c = claude_working();
    claude_event(&mut c, CLAUDE_CALL);
    assert_eq!(
        written(c.interrupt(1).unwrap()),
        json!({"type":"control_request","request_id":"3",
            "request":{"subtype":"interrupt", "cancel_queued":true}})
    );
    assert_eq!(c.session.state, State::Interrupting(1));
    claude_event(
        &mut c,
        r#"{"type":"control_response","response":{"subtype":"success","request_id":"3","response":{"still_queued":[]}}}"#,
    );
    claude_event(
        &mut c,
        r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t","is_error":true,"content":"stopped"}]}}"#,
    );
    claude_event(
        &mut c,
        r#"{"type":"result","subtype":"error_during_execution","is_error":true,"terminal_reason":"aborted_tools","errors":["[ede_diagnostic]"]}"#,
    );
    claude_event(&mut c, CLAUDE_IDLE);
    assert_eq!(c.session.state, State::Ready);
    assert_eq!(
        c.session.items[1..],
        [
            Item::Tool {
                id: "t".into(),
                name: "Bash".into(),
                arguments: json!({"command":"sleep 30"}),
                status: ToolStatus::Unknown,
                result: vec![json!({"type":"text","text":"stopped"})],
            },
            Item::Outcome(Outcome::Interrupted)
        ]
    );
}

const CLAUDE_RESULT: &str = r#"{"type":"result","subtype":"success"}"#;

/// Steers Claude and returns the lifecycle record of the steer in `state`.
fn claude_steer(c: &mut Conversation, steer: &str) -> impl Fn(&str) -> String + use<> {
    let sent = written(send(c, steer).unwrap());
    let uuid = sent["uuid"].as_str().unwrap().to_owned();
    assert_eq!(
        sent,
        json!({"type":"user", "session_id":"", "uuid":uuid, "priority":"next",
            "message":{"role":"user", "content":steer}})
    );
    move |state| {
        format!(r#"{{"type":"command_lifecycle","command_uuid":"{uuid}","state":"{state}"}}"#)
    }
}

#[test]
fn claude_takes_a_steer_after_the_running_tool() {
    let mut c = claude_working();
    claude_event(&mut c, CLAUDE_CALL);
    let lifecycle = claude_steer(&mut c, "stop");
    claude_event(&mut c, &lifecycle("queued"));
    assert_eq!(queued(&c), ["stop"]);
    claude_event(
        &mut c,
        r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t","content":[{"type":"text","text":"done"},{"type":"image","source":{"type":"base64","media_type":"image/png","data":"iVBORw0KGgo="}}]}]}}"#,
    );
    claude_event(&mut c, &lifecycle("started"));
    assert_eq!(queued(&c), [] as [&str; 0]);
    claude_event(&mut c, CLAUDE_RESULT);
    claude_event(&mut c, CLAUDE_IDLE);
    assert_eq!(
        c.session.items,
        [
            user("slow"),
            Item::Tool {
                id: "t".into(),
                name: "Bash".into(),
                arguments: json!({"command":"sleep 30"}),
                status: ToolStatus::Succeeded,
                result: vec![json!({"type":"text","text":"done"})],
            },
            user("stop"),
            Item::Outcome(Outcome::Completed)
        ]
    );
    assert_eq!(c.session.state, State::Ready);
}

#[test]
fn claude_runs_a_late_steer_before_ending_the_work() {
    let mut c = claude_working();
    claude_event(&mut c, CLAUDE_RESULT);
    let lifecycle = claude_steer(&mut c, "late");
    claude_event(&mut c, CLAUDE_IDLE);
    assert_eq!(c.session.state, State::Working(1));
    claude_event(&mut c, &lifecycle("started"));
    claude_event(&mut c, r#"{"type":"system","subtype":"init"}"#);
    claude_event(&mut c, CLAUDE_RESULT);
    claude_event(&mut c, CLAUDE_IDLE);
    assert_eq!(
        c.session.items,
        [
            user("slow"),
            user("late"),
            Item::Outcome(Outcome::Completed)
        ]
    );
    assert_eq!(c.session.state, State::Ready);
}

#[test]
fn claude_interrupt_drops_steers_not_taken() {
    let mut c = claude_working();
    let lifecycle = claude_steer(&mut c, "never");
    c.interrupt(1).unwrap();
    claude_event(&mut c, &lifecycle("cancelled"));
    claude_event(
        &mut c,
        r#"{"type":"result","subtype":"error_during_execution","is_error":true,"terminal_reason":"aborted_streaming"}"#,
    );
    claude_event(&mut c, CLAUDE_IDLE);
    assert_eq!(queued(&c), [] as [&str; 0]);
    assert_eq!(
        c.session.items,
        [user("slow"), Item::Outcome(Outcome::Interrupted)]
    );
    assert_eq!(c.session.state, State::Ready);
}

#[test]
fn claude_refused_interrupt_resumes_work() {
    let mut c = claude_working();
    c.interrupt(1).unwrap();
    claude_event(
        &mut c,
        r#"{"type":"control_response","response":{"subtype":"error","request_id":"3","error":"no"}}"#,
    );
    assert_eq!(c.session.state, State::Working(1));
}

#[test]
fn claude_failure_before_ready_fails_startup() {
    for input in [
        "Error: not logged in",
        r#"{"type":"result","subtype":"error_during_execution","is_error":true,"errors":["No conversation found with session ID: x"]}"#,
    ] {
        let (mut c, _) = start_claude();
        assert_eq!(c.feed(format!("{input}\n").as_bytes()), Some(Command::Stop));
        c.exited(ChildExit::Code(1));
        assert!(matches!(c.session.state, State::Stopped(Stop::Failed(_))));
    }
}

fn claude_event(c: &mut Conversation, record: &str) {
    assert_eq!(c.feed(format!("{record}\n").as_bytes()), None, "{record}");
}

fn claude_reply(c: &mut Conversation, record: &Value) -> Option<Command> {
    c.feed(format!("{record}\n").as_bytes())
}

#[test]
fn claude_tells_how_full_its_context_is_after_each_response() {
    let mut c = claude_working();
    let stop = json!({"type":"stream_event", "event":{"type":"message_stop"}});
    let mut answer = |mut response: Value| {
        let request = written(claude_reply(&mut c, &stop).unwrap());
        assert_eq!(
            request["request"],
            json!({"subtype":"get_context_usage", "detail":"summary"})
        );
        response["request_id"] = request["request_id"].clone();
        let reply = json!({"type":"control_response", "response":response});
        assert_eq!(claude_reply(&mut c, &reply), None);
        c.session.context
    };
    let told = |percent| json!({"subtype":"success", "response":{"percentage":percent}});
    assert_eq!(answer(told(63)), Some(63));
    assert_eq!(answer(told(24)), Some(24));
    // As of a Claude Code that doesn't know the request.
    let unknown = json!({"subtype":"error", "error":"unknown request"});
    assert_eq!(answer(unknown), None);
}

#[test]
fn claude_lists_models_once_with_aliases_named_for_the_last() {
    let c = claude_ready();
    let names = |setting: &Setting| -> Vec<(String, String)> {
        (setting.choices.iter())
            .map(|c| (c.value.clone(), c.name.clone()))
            .collect()
    };
    let pair = |value: &str, name: &str| (value.to_owned(), name.to_owned());
    assert_eq!(
        names(&c.session.settings[0]),
        [
            pair("claude-opus-5-5", "Opus"),
            pair("claude-haiku-5-5", "Haiku")
        ]
    );
    assert_eq!(
        names(&c.session.settings[1]),
        [
            pair("low", "Low"),
            pair("medium", "Medium"),
            pair("high", "High")
        ]
    );
}

#[test]
fn claude_applies_a_setting_and_reports_what_it_left() {
    for (response, refused) in [
        (json!({"subtype":"success"}), None),
        (
            json!({"subtype":"error", "error":"no such model"}),
            Some("no such model"),
        ),
    ] {
        let mut c = claude_ready();
        let request = written(choose(&mut c, "model", "claude-haiku-5-5").unwrap());
        assert_eq!(request["request_id"], "3");
        // Haiku takes no effort, so Claude chooses.
        assert_eq!(
            request["request"],
            json!({"subtype":"apply_flag_settings",
                "settings":{"model":"claude-haiku-5-5", "effortLevel":null}})
        );
        let mut response = response;
        response["request_id"] = "3".into();
        let record = json!({"type":"control_response", "response":response});
        if refused.is_none() {
            let reread = written(claude_reply(&mut c, &record).unwrap());
            assert_eq!(
                reread,
                json!({"type":"control_request", "request_id":"4",
                    "request":{"subtype":"get_settings"}})
            );
            assert_eq!(pending(&c).0, [("model", "claude-haiku-5-5")]);
            let settings = json!({"type":"control_response", "response":{"subtype":"success",
                "request_id":"4", "response":{"applied":{"model":"claude-haiku-5-5"}}}});
            assert_eq!(claude_reply(&mut c, &settings), None);
            assert_eq!(values(&c.session.settings), [("model", "claude-haiku-5-5")]);
        } else {
            assert_eq!(claude_reply(&mut c, &record), None);
            assert_eq!(
                values(&c.session.settings),
                [("model", "claude-opus-5-5"), ("effort", "medium")]
            );
        }
        assert_eq!(pending(&c), (vec![], refused));
    }
    let mut c = claude_ready();
    let request = written(choose(&mut c, "effort", "high").unwrap());
    assert_eq!(
        request["request"]["settings"],
        json!({"model":"claude-opus-5-5", "effortLevel":"high"})
    );
}

#[test]
fn claude_replays_a_model_change_as_command_output_outside_a_run() {
    let mut c = claude_ready();
    let output = "<local-command-stdout>Set model to `claude-haiku-5-5`</local-command-stdout>";
    let replay = json!({"type":"user", "isReplay":true, "local_command_run":{"command":"model"},
        "message":{"role":"user", "content":output}});
    assert_eq!(claude_reply(&mut c, &replay), None);
    assert_eq!(c.session.state, State::Ready);
    assert_eq!(c.session.items, []);
}

#[test]
fn claude_tells_the_usage_of_its_subscription() {
    let mut c = claude_working();
    claude_event(
        &mut c,
        r#"{"type":"rate_limit_event","rate_limit_info":{"unifiedWindows":{"five_hour":{"utilization":0.29,"resetsAt":1793767800,"status":"allowed"},"seven_day":{"utilization":1.02,"resetsAt":1794193200,"status":"rejected"}}}}"#,
    );
    let limit = |seconds, used, resets| UsageLimit {
        seconds,
        used,
        resets,
    };
    let limits = vec![
        limit(18_000, 29, 1_793_767_800_000),
        limit(604_800, 102, 1_794_193_200_000),
    ];
    let usage = Usage {
        harness: "claude".into(),
        models: String::new(),
        limits,
    };
    assert_eq!(c.session.usage, [Ok(usage)]);

    // Without a reading the work goes on.
    c.session.usage.clear();
    claude_event(
        &mut c,
        r#"{"type":"rate_limit_event","rate_limit_info":{}}"#,
    );
    assert!(matches!(c.session.usage[..], [Err(_)]));
    assert_eq!(c.session.state, State::Working(1));
}
