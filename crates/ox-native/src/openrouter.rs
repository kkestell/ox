//! `OpenRouter`: the models it offers.

use anyhow::{Context, Result};
use jiff::Timestamp;
use serde::Deserialize;
use serde_json::Value;

use crate::provider::effort;
use crate::wire::Model;

/// How long ago `OpenRouter` can have added a model, in seconds: half a year. It lists hundreds.
const RECENT: i64 = 183 * 24 * 60 * 60;

/// The recent models in `OpenRouter`'s list that can run agents, by name.
pub fn models(answer: Value) -> Result<Vec<Model>> {
    #[derive(Deserialize)]
    struct Answer {
        data: Vec<Listed>,
    }
    #[derive(Deserialize)]
    struct Listed {
        id: String,
        name: String,
        created: i64,
        context_length: Option<u64>,
        architecture: Architecture,
        pricing: Pricing,
        supported_parameters: Vec<String>,
        /// The APIs that serve it.
        #[serde(default)]
        endpoints: Vec<String>,
        reasoning: Option<Reasoning>,
    }
    #[derive(Deserialize)]
    struct Architecture {
        input_modalities: Vec<String>,
        output_modalities: Vec<String>,
    }
    #[derive(Deserialize)]
    struct Pricing {
        prompt: String,
    }
    #[derive(Deserialize)]
    struct Reasoning {
        supported_efforts: Option<Vec<String>>,
        default_effort: Option<String>,
    }
    let answer = Answer::deserialize(answer).context("invalid OpenRouter models")?;
    let since = Timestamp::now().as_second() - RECENT;
    let has = |list: &[String], value: &str| list.iter().any(|item| item == value);
    let usable = answer.data.into_iter().filter(|model| {
        model.created >= since
            && has(&model.supported_parameters, "tools")
            && has(&model.endpoints, "/api/v1/responses")
            && has(&model.architecture.input_modalities, "text")
            && has(&model.architecture.output_modalities, "text")
            // A router, which picks the model itself.
            && !model.pricing.prompt.starts_with('-')
    });
    let models = usable.map(|model| {
        let (efforts, default) = match model.reasoning {
            Some(reasoning) => (reasoning.supported_efforts, reasoning.default_effort),
            None => (None, None),
        };
        let efforts = efforts.unwrap_or_default();
        Model {
            id: model.id,
            name: model.name,
            effort: effort(&efforts, default),
            efforts,
            context: model.context_length.unwrap_or_default(),
            images: has(&model.architecture.input_modalities, "image"),
        }
    });
    let mut models: Vec<_> = models.collect();
    models.sort_by_key(|model| model.name.to_lowercase());
    Ok(models)
}
