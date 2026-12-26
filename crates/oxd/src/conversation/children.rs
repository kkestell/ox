//! Which models and efforts a session's children can run on: its own, and those the user allows.

use std::collections::BTreeMap;
use std::iter;

use anyhow::{Result, bail};
use ox_protocol::{Choice, EFFORT, HarnessModel, MODEL, Model, Setting};

use super::run::required;
use super::store::Setup;
use crate::told;

/// The settings `parent` runs on once its agent applies those pending.
fn current(parent: &Setup) -> Vec<Setting> {
    let settings = parent.settings.iter().cloned().map(|mut setting| {
        if let Some(value) = parent.pending.get(&setting.id) {
            setting.value.clone_from(value);
        }
        setting
    });
    settings.collect()
}

fn value<'a>(settings: &'a [Setting], id: &str) -> Option<&'a str> {
    let setting = settings.iter().find(|setting| setting.id == id)?;
    Some(&setting.value)
}

/// The value of the setting `id`, as a choice.
fn choice(settings: &[Setting], id: &str) -> Option<Choice> {
    let setting = settings.iter().find(|setting| setting.id == id)?;
    let mut choices = setting.choices.iter();
    let named = choices.find(|choice| choice.value == setting.value);
    Some(named.cloned().unwrap_or_else(|| Choice {
        value: setting.value.clone(),
        name: setting.value.clone(),
    }))
}

/// The models a child of `parent` can run on when the user allows `allowed`: the parent's own, if
/// its agent offers a choice, then the others.
pub(super) fn models(parent: &Setup, mut allowed: Vec<HarnessModel>) -> Vec<HarnessModel> {
    let settings = current(parent);
    let Some(model) = choice(&settings, MODEL) else {
        return allowed;
    };
    let is_own = |a: &HarnessModel| a.harness == parent.harness && a.model.id == model.value;
    let mut efforts = match allowed.iter().position(is_own) {
        Some(index) => allowed.remove(index).model.efforts,
        None => Vec::new(),
    };
    if let Some(effort) = choice(&settings, EFFORT)
        && !efforts.iter().any(|allowed| allowed.value == effort.value)
    {
        efforts.insert(0, effort);
    }
    let own = HarnessModel {
        harness: parent.harness.clone(),
        model: Model {
            id: model.value,
            name: model.name,
            efforts,
        },
    };
    iter::once(own).chain(allowed).collect()
}

/// The settings a child of `parent` starts with on `harness`: `chosen`, over the parent's on the
/// same harness.
///
/// # Errors
/// If they are neither the parent's own model and effort nor ones in `allowed`.
pub(super) fn settings(
    parent: &Setup,
    harness: &str,
    chosen: BTreeMap<String, String>,
    allowed: Vec<HarnessModel>,
) -> Result<Vec<Setting>> {
    let own = current(parent);
    let mut settings = own.clone();
    if harness != parent.harness {
        settings.clear();
    }
    let chose_effort = chosen.contains_key(EFFORT);
    settings.retain(|setting| !chosen.contains_key(&setting.id));
    settings.extend(required(chosen));
    let inherits = |id| value(&settings, id) == value(&own, id);
    if harness == parent.harness && inherits(MODEL) && inherits(EFFORT) {
        return Ok(settings);
    }
    let model = allowed
        .iter()
        .find(|a| a.harness == harness && Some(&*a.model.id) == value(&settings, MODEL));
    if let Some(HarnessModel { model, .. }) = model {
        if model.efforts.is_empty() && !chose_effort {
            // The parent's means nothing to a model that takes none.
            settings.retain(|setting| setting.id != EFFORT);
        }
        let allows = match value(&settings, EFFORT) {
            Some(effort) => model.efforts.iter().any(|choice| choice.value == effort),
            None => model.efforts.is_empty(),
        };
        if allows {
            return Ok(settings);
        }
    }
    bail!(
        "the user doesn’t allow a child on that model and effort. These are allowed:\n{}",
        told::models(&models(parent, allowed))
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn offered(id: &str, efforts: &[&str]) -> Model {
        Model {
            id: id.into(),
            name: id.to_uppercase(),
            efforts: efforts.iter().map(|level| Choice::effort(level)).collect(),
        }
    }

    fn on(harness: &str, model: Model) -> HarnessModel {
        HarnessModel {
            harness: harness.into(),
            model,
        }
    }

    /// A session on `small` at low, once its agent applies `pending`.
    fn parent(pending: &[(&str, &str)]) -> Setup {
        let models = [
            offered("small", &["low", "high"]),
            offered("deep", &["low", "high"]),
            offered("plain", &[]),
        ];
        Setup {
            parent: None,
            origin: "/project".into(),
            directory: "/project".into(),
            harness: "ox".into(),
            settings: Setting::on_model(&models, "small".into(), "low".into()),
            pending: chosen(pending),
            unread: None,
        }
    }

    fn chosen(settings: &[(&str, &str)]) -> BTreeMap<String, String> {
        (settings.iter())
            .map(|&(id, value)| (id.into(), value.into()))
            .collect()
    }

    #[test]
    fn a_child_can_always_run_on_its_parents_own_model_and_effort() {
        let own = |parent: &Setup, choice: &[(&str, &str)]| {
            let settings = settings(parent, "ox", chosen(choice), Vec::new())?;
            let value = |id| value(&settings, id).map(String::from);
            anyhow::Ok((value(MODEL), value(EFFORT)))
        };
        let small = (Some("small".into()), Some("low".into()));
        assert_eq!(own(&parent(&[]), &[]).unwrap(), small);
        let named = [("model", "small"), ("effort", "low")];
        assert_eq!(own(&parent(&[]), &named).unwrap(), small);
        own(&parent(&[]), &[("effort", "high")]).unwrap_err();
        own(&parent(&[]), &[("model", "deep")]).unwrap_err();
        // What the user chose for the parent counts before its agent applies it.
        let deep = parent(&[("model", "deep")]);
        let expected = (Some("deep".into()), Some("low".into()));
        assert_eq!(own(&deep, &[]).unwrap(), expected);
        own(&deep, &[("model", "small")]).unwrap_err();
        assert_eq!(models(&deep, vec![]), [on("ox", offered("deep", &["low"]))]);
    }

    #[test]
    fn a_child_on_another_model_keeps_an_effort_only_if_that_is_allowed_there() {
        let allowed = || {
            vec![
                on("claude", offered("small", &["high"])),
                on("ox", offered("small", &["high"])),
                on("ox", offered("plain", &[])),
                on("ox", offered("deep", &["low"])),
            ]
        };
        let effort = |harness, choice: &[(&str, &str)]| {
            let settings = settings(&parent(&[]), harness, chosen(choice), allowed())?;
            anyhow::Ok(value(&settings, EFFORT).map(String::from))
        };
        let low = Some("low".into());
        assert_eq!(effort("ox", &[("model", "deep")]).unwrap(), low);
        assert_eq!(effort("ox", &[("model", "plain")]).unwrap(), None);
        effort("ox", &[("model", "plain"), ("effort", "low")]).unwrap_err();
        effort("ox", &[("model", "deep"), ("effort", "high")]).unwrap_err();
        // The parent's own model and effort are its own harness's.
        effort("claude", &[("model", "small"), ("effort", "low")]).unwrap_err();
        effort("claude", &[("model", "small"), ("effort", "high")]).unwrap();
        // The parent's own model comes first, once.
        let mut expected = allowed();
        expected.remove(1);
        expected.insert(0, on("ox", offered("small", &["low", "high"])));
        assert_eq!(models(&parent(&[]), allowed()), expected);
    }
}
