//! The user's key for web search, through a real daemon. Checking a new one needs Brave, so none is
//! saved here but in the database.

mod common;

use ox_protocol::{ApprovalMode, RequestBody, ResponseBody};
use rusqlite::Connection;
use serde_json::json;

use common::{Agent, request, roots, scripted};

#[test]
fn a_saved_key_is_told_of_until_it_is_removed_and_no_search_goes_without_one() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let saved = |body| match request(&paths, body) {
        ResponseBody::SearchKey { saved } => saved,
        reply => panic!("unexpected reply: {reply:?}"),
    };
    assert!(!saved(RequestBody::ReadSearchKey));
    let db = Connection::open(paths.database()).unwrap();
    db.execute("INSERT INTO search_key VALUES (1, '<key>')", [])
        .unwrap();
    assert!(saved(RequestBody::ReadSearchKey));
    assert!(!saved(RequestBody::RemoveSearchKey));
    assert!(!saved(RequestBody::ReadSearchKey));
    let agent = Agent::working(&paths, ApprovalMode::Yolo);
    let refused = agent.call("web_search", &json!({"query":"red"}));
    let refused = refused.unwrap_err();
    assert!(refused.contains("Settings > Web Search"), "{refused}");
}
