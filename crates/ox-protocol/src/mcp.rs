use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::ServerName;

/// How to run an MCP server of the user's, which speaks on its standard streams.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpServer {
    /// Its name.
    pub name: ServerName,
    /// The program, by its path or its name on the search path.
    pub command: String,
    /// The program's arguments.
    pub args: Vec<String>,
    /// The variables to set for it, over those it inherits.
    pub env: BTreeMap<String, String>,
}

/// An MCP server as the user saved it, without the values of its variables, which can be secret.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpServerInfo {
    /// Its name.
    pub name: ServerName,
    /// The program, by its path or its name on the search path.
    pub command: String,
    /// The program's arguments.
    pub args: Vec<String>,
    /// The names of the variables set for it.
    pub env: Vec<String>,
    /// Whether agents get its tools.
    pub on: bool,
}

/// An MCP server to save.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpServerDraft {
    /// Its name as the user typed it. Refused unless it is a [`ServerName`].
    pub name: String,
    /// The program, by its path or its name on the search path.
    pub command: String,
    /// The program's arguments.
    pub args: Vec<String>,
    /// All the variables to set for it. One without a value keeps what the server it replaces has.
    pub env: BTreeMap<String, Option<String>>,
}

/// A call of a tool of an MCP server.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpCall {
    /// The tool, as agents know it: the server's name, two underscores and the tool's.
    pub name: String,
    /// Its arguments.
    pub arguments: Value,
}

/// Something to do with the user's MCP servers. `ResponseBody::McpServers` answers all but `Launch`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "request", rename_all = "snake_case")]
pub enum McpServersRequest {
    /// List them.
    Read,
    /// Add one, which starts out on, or replace one, once it starts and lists its tools. Other
    /// requests don't wait for that. Refused if another has its name.
    Save {
        /// The name of the one it replaces, if any.
        replaces: Option<ServerName>,
        /// The server.
        server: McpServerDraft,
    },
    /// Turn one on or off.
    Switch {
        /// Its name.
        name: ServerName,
        /// Whether agents get its tools.
        on: bool,
    },
    /// Forget one.
    Remove {
        /// Its name.
        name: ServerName,
    },
    /// Read how to run those that are on, for an agent's tool server, in answer to which
    /// `ResponseBody::LaunchMcpServers` has the values of their variables. A device is refused.
    Launch,
}
