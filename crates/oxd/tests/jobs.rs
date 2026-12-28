//! Exercise scheduled jobs through a real daemon and the tool it gives a scripted agent. What
//! happens as their time comes is tested in `oxd` itself, which can say what time it is.

mod common;

use ox_protocol::{ApprovalMode, Decision, JobInfo, Output, Paths, RequestBody, ResponseBody};
use serde_json::{Value, json};

use common::{Agent, HARNESS, call, no, received, request, roots, scripted, session};

fn create(command: &str) -> Value {
    json!({"action":"create", "schedule":"0 0 1 1 *", "command":command,
        "description":format!("Run {command}")})
}

fn jobs(paths: &Paths) -> Vec<JobInfo> {
    session(paths, "project-1").jobs
}

#[test]
fn jobs_belong_to_their_session_and_outlive_the_daemon() {
    let (_dir, paths) = roots();
    let daemon = scripted(&paths, &[]);
    let mut agent = Agent::working(&paths, ApprovalMode::Yolo);
    let told = agent.call("cron", &create("true")).unwrap();
    let [job] = &*jobs(&paths) else {
        panic!("expected one job")
    };
    let created = format!("Created job {}. It next runs at ", job.id);
    assert!(told.starts_with(&created), "{told}");
    assert!(told.contains("-01-01 00:00."), "{told}");
    assert_eq!(job.schedule.as_str(), "0 0 1 1 *");
    let directory = paths.state().join("project").canonicalize().unwrap();
    assert_eq!(job.directory, directory.display().to_string());
    let (_, _, Output::Scheduled { job: shown }) = agent.called() else {
        panic!("the user wasn’t shown the job")
    };
    assert_eq!(&shown, job);
    agent.call("cron", &create("false")).unwrap();

    let mode = ApprovalMode::Yolo;
    let other = common::starting(&paths, "other", HARNESS, &[], mode, "wait");
    common::started(request(&paths, other));
    received(&paths, "other", 1);
    let delete = json!({"action":"delete", "job_id":job.id});
    let foreign = call(&paths, "other", "cron", &delete).unwrap_err();
    assert_eq!(foreign, format!("no job {}", job.id));
    let list = json!({"action":"list"});
    let none = call(&paths, "other", "cron", &list).unwrap();
    assert_eq!(none, "You have no jobs.");

    let before = jobs(&paths);
    drop(daemon);
    let _daemon = scripted(&paths, &[]);
    assert_eq!(jobs(&paths), before);
    // Its first turn ended as it continued after the restart.
    received(&paths, "project", 2);
    agent.work(3);
    let listed = agent.call("cron", &list).unwrap();
    let listed: Vec<Value> = listed
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(listed[0]["job_id"], job.id);
    assert_eq!(listed[1]["command"], "false");
    assert_eq!(agent.call("cron", &delete).unwrap(), "Deleted it.");
    let left = before[1].id;
    assert_eq!(jobs(&paths)[0].id, left);
    let session = agent.id;
    agent.accepted(RequestBody::DeleteJob { session, job: left });
    assert_eq!(jobs(&paths), []);
    let gone = request(&paths, RequestBody::DeleteJob { session, job: left });
    let message = format!("no job {left}");
    assert_eq!(gone, ResponseBody::Error { message });
}

#[test]
fn manual_asks_once_before_a_job_is_created() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let mut agent = Agent::working(&paths, ApprovalMode::Manual);
    let make = create("true");
    let denied = agent.decide(("cron", &make), no(""), |approval| {
        assert_eq!(approval.arguments, make);
    });
    denied.unwrap_err();
    assert_eq!(jobs(&paths), []);
    let allowed = agent.decide(("cron", &make), Decision::Allow, |_| ());
    allowed.unwrap();
    let job = jobs(&paths)[0].id;
    agent.call("cron", &json!({"action":"list"})).unwrap();
    let delete = json!({"action":"delete", "job_id":job});
    agent.call("cron", &delete).unwrap();
}

#[test]
fn a_job_that_makes_no_sense_is_refused_with_the_reason() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let agent = Agent::working(&paths, ApprovalMode::Yolo);
    let mut job = create("true");
    job["schedule"] = json!("0 0 30 2 *");
    let never = agent.call("cron", &job).unwrap_err();
    assert_eq!(never, "“0 0 30 2 *” never comes");
    let mut job = create(" ");
    assert_eq!(agent.call("cron", &job).unwrap_err(), "command is blank");
    job["description"] = json!("");
    let blank = agent.call("cron", &job).unwrap_err();
    assert_eq!(blank, "description is blank");
    assert_eq!(jobs(&paths), []);
}

#[test]
fn a_deleted_session_takes_its_jobs_with_it() {
    let (_dir, paths) = roots();
    let daemon = scripted(&paths, &[]);
    let agent = Agent::working(&paths, ApprovalMode::Yolo);
    agent.call("cron", &create("true")).unwrap();
    let session = agent.id;
    common::interrupt(&paths, session);
    agent.accepted(RequestBody::DeleteSession { session });
    drop(daemon);
    let _daemon = scripted(&paths, &[]);
    assert_eq!(common::sessions(&paths), []);
}
