//! `OpenCode` Go: the models a subscription offers and how much of it is used.

use std::collections::BTreeMap;

use anyhow::{Context, Result, ensure};
use jiff::tz::TimeZone;
use jiff::{Timestamp, ToSpan};
use ox_harness::UsageLimit;
use serde::Deserialize;
use serde_json::Value;

use crate::provider::effort;
use crate::wire::Model;

const HOUR: u64 = 60 * 60;

/// The models that run agents in `OpenCode`'s list, in its order.
pub fn models(answer: Value) -> Result<Vec<Model>> {
    #[derive(Deserialize)]
    struct Answer {
        data: Vec<Listed>,
    }
    #[derive(Deserialize)]
    struct Listed {
        id: String,
        name: String,
        r#type: String,
        capabilities: Capabilities,
        #[serde(default)]
        limit: Limit,
        modalities: Modalities,
    }
    #[derive(Deserialize)]
    struct Capabilities {
        tools: Option<Tools>,
        reasoning: Option<Reasoning>,
    }
    #[derive(Deserialize)]
    struct Tools {
        supported: bool,
    }
    #[derive(Deserialize)]
    struct Reasoning {
        #[serde(default)]
        effort: Vec<String>,
        default: Option<Value>,
    }
    #[derive(Default, Deserialize)]
    struct Limit {
        #[serde(default)]
        context: u64,
    }
    #[derive(Deserialize)]
    struct Modalities {
        input: Vec<String>,
    }
    let answer = Answer::deserialize(answer).context("invalid OpenCode models")?;
    let usable = answer.data.into_iter().filter(|model| {
        let tools = model.capabilities.tools.as_ref();
        model.r#type == "chat" && tools.is_some_and(|tools| tools.supported)
    });
    let models = usable.map(|model| {
        let (efforts, default) = match model.capabilities.reasoning {
            Some(reasoning) => (reasoning.effort, reasoning.default),
            None => (Vec::new(), None),
        };
        let default = default.and_then(|default| Some(default["value"].as_str()?.to_owned()));
        Model {
            id: model.id,
            name: model.name,
            effort: effort(&efforts, default),
            efforts,
            context: model.limit.context,
            images: model
                .modalities
                .input
                .iter()
                .any(|kind| kind.starts_with("image")),
        }
    });
    Ok(models.collect())
}

/// The subscription's limits, in an answer about its usage.
pub fn limits(answer: Value) -> Result<Vec<UsageLimit>> {
    #[derive(Deserialize)]
    struct Answer {
        usage: BTreeMap<String, Limit>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Limit {
        percent: u32,
        resets_at: String,
    }
    let usage = Answer::deserialize(answer)
        .context("invalid OpenCode usage")?
        .usage;
    let mut limits = Vec::new();
    for (name, hours) in [
        ("rolling", Some(5)),
        ("weekly", Some(7 * 24)),
        ("monthly", None),
    ] {
        let Some(limit) = usage.get(name) else {
            continue;
        };
        let resets: Timestamp = (limit.resets_at.parse()).context("invalid OpenCode usage")?;
        limits.push(UsageLimit {
            seconds: match hours {
                Some(hours) => hours * HOUR,
                None => month_before(resets)?,
            },
            used: limit.percent,
            resets: resets.as_millisecond().try_into()?,
        });
    }
    ensure!(!limits.is_empty(), "OpenCode told no usage");
    Ok(limits)
}

/// How many seconds the billing month that ends at `end` lasts. It begins on the same day of the
/// month before, or from the last day of a month, on the last day of the one before.
fn month_before(end: Timestamp) -> Result<u64> {
    let end = end.to_zoned_datetime(TimeZone::UTC);
    let mut start = end.checked_sub(1.month())?;
    if end.date() == end.date().last_of_month() {
        start = start.last_of_month()?;
    }
    Ok(start.duration_until(&end).as_secs().unsigned_abs())
}

#[test]
fn a_month_from_the_last_day_begins_on_the_last_day() {
    let days = |end: &str| month_before(end.parse().unwrap()).unwrap() / 24 / HOUR;
    assert_eq!(days("2026-12-15T10:00:00Z"), 30);
    assert_eq!(days("2026-03-31T10:00:00Z"), 31);
    assert_eq!(days("2026-04-30T10:00:00Z"), 30);
}
