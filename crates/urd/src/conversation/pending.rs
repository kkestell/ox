use std::collections::BTreeMap;

use anyhow::{Result, ensure};
use ur_harness::{MODEL, Setting};
use ur_protocol::SessionInfo;

/// The settings the user chose and the agent has yet to apply. It takes them one at a time.
#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct Pending {
    /// The latest value chosen for each setting, by the setting's ID.
    values: BTreeMap<String, String>,
    /// The setting and value the agent was asked for and has not answered. A value for the
    /// setting stays in `values` until it does.
    asked: Option<(String, String)>,
    /// Why a choice was given up: the first since the user last chose, as that can be why others
    /// were.
    pub refused: Option<String>,
}

fn on(settings: &[Setting], id: &str, value: &str) -> bool {
    settings.iter().any(|s| s.id == id && s.value == value)
}

fn offers(settings: &[Setting], id: &str, value: &str) -> bool {
    let mut settings = settings.iter();
    settings.any(|s| s.id == id && s.choices.iter().any(|c| c.value == value))
}

impl Pending {
    pub fn new(values: BTreeMap<String, String>) -> Self {
        Self {
            values,
            ..Self::default()
        }
    }

    pub fn values(&self) -> &BTreeMap<String, String> {
        &self.values
    }

    pub fn is_empty(&self) -> bool {
        self.values.is_empty()
    }

    pub fn summarize(&self, info: &mut SessionInfo) {
        info.pending.clone_from(&self.values);
        info.refused.clone_from(&self.refused);
    }

    /// Whether the agent's model now is the one a choice for `id` is for. While another is
    /// pending, only that one can tell whether it takes the value.
    fn judged(&self, id: &str) -> bool {
        id == MODEL || !self.values.contains_key(MODEL)
    }

    /// Choose `value` for the setting `id` of a session on `settings`, in place of any earlier
    /// choice.
    pub fn choose(&mut self, settings: &[Setting], id: String, value: String) -> Result<()> {
        ensure!(
            !self.judged(&id) || offers(settings, &id, &value),
            "the agent doesn’t offer {value} for {id}"
        );
        self.refused = None;
        self.values.insert(id, value);
        self.settle(settings);
        Ok(())
    }

    /// Forget the choices that `settings`, the session's now, already have or no longer offer.
    /// Those that depend on a pending model wait for it, and all wait for an answer under way.
    pub fn settle(&mut self, settings: &[Setting]) {
        if self.asked.is_some() {
            return;
        }
        let refused = &mut self.refused;
        let mut waits = |id: &String, value: &mut String| {
            if on(settings, id, value) {
                return false;
            }
            let offered = offers(settings, id, value);
            if !offered {
                refused.get_or_insert_with(|| format!("the agent doesn’t offer {value} for {id}"));
            }
            offered
        };
        self.values
            .retain(|id, value| id != MODEL || waits(id, value));
        if !self.values.contains_key(MODEL) {
            self.values.retain(waits);
        }
    }

    /// The setting and value to ask the idle agent for now: the model first, as it decides the
    /// efforts, and then in the agent's order.
    pub fn ask(&mut self, settings: &[Setting]) -> Option<(String, String)> {
        if self.asked.is_some() {
            return None;
        }
        let mut ids = [MODEL].into_iter().chain(settings.iter().map(|s| &*s.id));
        self.asked = ids.find_map(|id| {
            let (id, value) = self.values.get_key_value(id)?;
            Some((id.clone(), value.clone()))
        });
        self.asked.clone()
    }

    /// The agent, now on `settings`, applied what it was asked for or refused it. A choice made
    /// since stays, as does one for a model chosen since.
    pub fn answered(&mut self, settings: &[Setting], result: Result<(), String>) {
        let (id, value) = self.asked.take().expect("the agent was asked");
        if self.judged(&id) && self.values.get(&id) == Some(&value) {
            self.values.remove(&id);
            let ignored = || format!("the agent accepted {value} for {id} but didn’t apply it");
            let refused = (result.err()).or_else(|| (!on(settings, &id, &value)).then(ignored));
            self.refused = self.refused.take().or(refused);
        }
        self.settle(settings);
    }
}
