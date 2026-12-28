use serde::{Deserialize, Serialize};

/// The name of a child session: letters, digits, `-` and `_`, and at least one of them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct ChildName(String);

impl ChildName {
    /// Whether a name can contain `c`.
    #[must_use]
    pub fn allows(c: char) -> bool {
        c.is_alphanumeric() || c == '-' || c == '_'
    }

    /// The name's text.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for ChildName {
    type Error = &'static str;

    fn try_from(name: String) -> Result<Self, Self::Error> {
        if name.is_empty() || !name.chars().all(Self::allows) {
            return Err("a name is letters, digits, - and _");
        }
        Ok(Self(name))
    }
}

impl From<ChildName> for String {
    fn from(name: ChildName) -> Self {
        name.0
    }
}

/// What the user calls an MCP server, which the names of its tools begin with.
///
/// It has up to [`LONGEST`](Self::LONGEST) letters of the English alphabet, digits and hyphens.
/// Model providers refuse most others in a tool's name, and an underscore could blur where the
/// server's name ends.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct ServerName(String);

impl ServerName {
    /// The most characters in a name.
    pub const LONGEST: usize = 24;

    /// The name's text.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for ServerName {
    type Error = String;

    fn try_from(name: String) -> Result<Self, Self::Error> {
        let allows = |c: char| c.is_ascii_alphanumeric() || c == '-';
        if name.is_empty() || name.len() > Self::LONGEST || !name.chars().all(allows) {
            return Err(format!(
                "a server’s name is up to {} letters, digits and hyphens",
                Self::LONGEST
            ));
        }
        Ok(Self(name))
    }
}

impl From<ServerName> for String {
    fn from(name: ServerName) -> Self {
        name.0
    }
}

/// The title an agent gives its session: one line of up to [`LONGEST`](Self::LONGEST) characters,
/// not all blank.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct SessionTitle(String);

impl SessionTitle {
    /// The most characters in a title.
    pub const LONGEST: usize = 80;
}

impl TryFrom<String> for SessionTitle {
    type Error = String;

    fn try_from(title: String) -> Result<Self, Self::Error> {
        let title = title.trim();
        let long = title.chars().count() > Self::LONGEST;
        if title.is_empty() || long || title.contains(char::is_control) {
            return Err(format!(
                "a title is one line of up to {} characters",
                Self::LONGEST
            ));
        }
        Ok(Self(title.into()))
    }
}

impl From<SessionTitle> for String {
    fn from(title: SessionTitle) -> Self {
        title.0
    }
}

#[test]
fn a_title_is_one_line_that_fits() {
    let title = |text: &str| SessionTitle::try_from(text.to_owned()).map(String::from);
    let longest = "é".repeat(SessionTitle::LONGEST);
    assert_eq!(title(&longest).unwrap(), longest);
    assert_eq!(title(" Fix the parser\n").unwrap(), "Fix the parser");
    for refused in ["", " \n", "two\nlines", &format!("{longest}é")] {
        title(refused).unwrap_err();
    }
}

#[test]
fn a_server_name_can_begin_a_tool_name() {
    let name = |text: &str| ServerName::try_from(text.to_owned());
    let longest = "a".repeat(ServerName::LONGEST);
    for allowed in ["chrome-devtools", "context7", &longest] {
        assert_eq!(name(allowed).unwrap().as_str(), allowed);
    }
    for refused in [
        "",
        "my server",
        "my_server",
        "sérver",
        &format!("{longest}a"),
    ] {
        name(refused).unwrap_err();
    }
}
