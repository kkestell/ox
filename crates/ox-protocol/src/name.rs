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
