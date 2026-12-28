use ox_cron::Schedule;
use ox_harness::ChildExit;
use serde::{Deserialize, Serialize};

/// What to do with a session's scheduled jobs.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum CronCall {
    /// Add one, which runs in the session's directory as it is now.
    Create {
        /// When it runs, by the computer's clock.
        schedule: Schedule,
        /// What Bash runs.
        command: String,
        /// Short label for it.
        description: String,
    },
    /// List them.
    List,
    /// Delete one, and stop any run of it.
    Delete {
        /// Its ID.
        job_id: i64,
    },
}

/// A command that a session's agent scheduled. What it prints becomes a message.
///
/// It doesn't run while the session is archived or stopped by the user, after a turn that failed,
/// or while the last thing it printed waits for the agent.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct JobInfo {
    /// Its ID, never used for another.
    pub id: i64,
    /// The agent's label for it.
    pub description: String,
    /// What Bash runs.
    pub command: String,
    /// Where it runs.
    pub directory: String,
    /// When it runs, by the computer's clock.
    pub schedule: Schedule,
    /// When that next comes, in milliseconds since the Unix epoch.
    pub next: u64,
    /// When the run under way started, if there is one, in milliseconds since the Unix epoch.
    pub running: Option<u64>,
    /// Its last run that ended without being stopped, if there was one.
    pub last: Option<JobRun>,
}

/// A run of a job that has ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct JobRun {
    /// When it ended, in milliseconds since the Unix epoch.
    pub at: u64,
    /// How.
    pub exit: ChildExit,
}
