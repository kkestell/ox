//! The Responses API, which every provider serves: one request to a model and its streamed answer.

use std::io::{BufRead, BufReader};
use std::sync::Weak;
use std::thread;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{Value, json};

use crate::conversation::Answer;
use crate::http;
use crate::provider::{Provider, Providers};

/// How long to wait before each new attempt at a request that failed for the moment.
pub const DELAYS: [Duration; 2] = [Duration::from_secs(2), Duration::from_secs(8)];

/// One request to a model.
#[derive(Debug)]
pub struct Request {
    pub provider: Provider,
    /// The ID of the conversation, by which providers find what they cached of it.
    pub conversation: String,
    pub body: Value,
}

/// What comes of an answer as it streams.
#[derive(Debug)]
pub enum Part {
    Text {
        thinking: bool,
        text: String,
    },
    /// The text or thought is complete.
    End,
    /// The answer broke off, and another attempt begins.
    Retry,
}

/// Why an attempt failed.
enum Failure {
    /// It may work soon.
    Temporary(String),
    Lasting(String),
}

/// The body that asks `model` at `effort`, if it takes one, to continue `input`.
pub fn body(
    provider: Provider,
    (model, effort): (&str, &str),
    conversation: &str,
    instructions: &str,
    tools: &[Value],
    input: &[Value],
) -> Value {
    let mut body = json!({
        "model":model,
        "instructions":instructions,
        "input":input,
        "tools":tools,
        "tool_choice":"auto",
        "parallel_tool_calls":true,
        "store":false,
        "stream":true,
        "prompt_cache_key":conversation,
    });
    // ChatGPT requires every property of a strict tool. Have it supply the shell's
    // two flags explicitly so it cannot leave out the command's description.
    if provider == Provider::ChatGpt {
        for tool in body["tools"].as_array_mut().expect("tools is a list") {
            if tool["name"] == "shell" {
                let schema = &mut tool["parameters"];
                let properties = schema["properties"].as_object().expect("shell arguments");
                schema["required"] = json!(properties.keys().collect::<Vec<_>>());
                tool["strict"] = json!(true);
            }
        }
    }
    if !effort.is_empty() {
        body["reasoning"] = json!({"effort":effort, "summary":"auto"});
        body["include"] = json!(["reasoning.encrypted_content"]);
    }
    body
}

/// Make `request` and pass on what comes of it, for as long as `wanted` lives. The error says
/// why there is no answer.
pub fn ask(
    providers: &Providers,
    request: &Request,
    delays: &[Duration],
    wanted: &Weak<()>,
    pass: impl Fn(Part),
) -> Result<Answer, String> {
    let mut delays = delays.iter();
    loop {
        let error = match attempt(providers, request, wanted, &pass) {
            Ok(answer) => return Ok(answer),
            Err(Failure::Lasting(error)) => return Err(error),
            Err(Failure::Temporary(error)) => error,
        };
        let Some(&delay) = delays.next() else {
            return Err(error);
        };
        thread::sleep(delay);
        if wanted.strong_count() == 0 {
            return Err(error);
        }
        pass(Part::Retry);
    }
}

fn attempt(
    providers: &Providers,
    request: &Request,
    wanted: &Weak<()>,
    pass: &impl Fn(Part),
) -> Result<Answer, Failure> {
    let endpoint = providers.endpoint(request.provider, &request.conversation);
    let (url, headers) = endpoint.map_err(|error| Failure::Lasting(format!("{error:#}")))?;
    let post = http::with(providers.client.post(&url), &headers)
        .header("Content-Type", "application/json")
        .header("Accept", "text/event-stream");
    let broken = |error: &dyn std::fmt::Display| Failure::Temporary(format!("{url}: {error}"));
    let mut answer = post
        .send(request.body.to_string())
        .map_err(|error| broken(&error))?;
    let status = answer.status();
    if !status.is_success() {
        let text = (answer.body_mut().read_to_string()).map_err(|error| broken(&error))?;
        let error = serde_json::from_str::<Value>(&text).unwrap_or_default();
        let message = format!("{url} answered {status}: {}", text.trim());
        let temporary = status.as_u16() == 429 || status.is_server_error();
        return Err(failure(&error["error"], message, temporary));
    }
    let mut stream = Stream::default();
    for line in BufReader::new(answer.into_body().into_reader()).lines() {
        if wanted.strong_count() == 0 {
            break;
        }
        let line = line.map_err(|error| broken(&error))?;
        // Each event is one line of JSON, among lines that name or separate events.
        let Some(event) = line.strip_prefix("data:").map(str::trim) else {
            continue;
        };
        if event == "[DONE]" {
            break;
        }
        let event = serde_json::from_str(event)
            .map_err(|error| Failure::Lasting(format!("{url} sent an invalid event: {error}")))?;
        if let Some(answer) = stream.event(event, pass)? {
            return Ok(answer);
        }
    }
    Err(broken(&"the answer broke off"))
}

/// The failure that a provider describes as `error`, told as `message`. `temporary` is whether to
/// try again unless `error` says better.
fn failure(error: &Value, message: String, temporary: bool) -> Failure {
    let codes = [&error["code"], &error["type"]].map(|code| code.as_str().unwrap_or_default());
    let any = |known: &[&str]| codes.iter().any(|code| known.contains(code));
    if any(&[
        "usage_limit_reached",
        "usage_not_included",
        "insufficient_quota",
    ]) {
        return Failure::Lasting(message);
    }
    let busy = [
        "rate_limit_exceeded",
        "server_error",
        "server_is_overloaded",
        "slow_down",
    ];
    if temporary || any(&busy) {
        Failure::Temporary(message)
    } else {
        Failure::Lasting(message)
    }
}

/// An answer so far.
#[derive(Default)]
struct Stream {
    items: Vec<Value>,
}

#[derive(Deserialize)]
struct Event {
    r#type: String,
    #[serde(default)]
    delta: Value,
    #[serde(default)]
    summary_index: usize,
    #[serde(default)]
    item: Value,
    #[serde(default)]
    response: Value,
    #[serde(default)]
    error: Value,
    #[serde(default)]
    code: Value,
    #[serde(default)]
    message: Value,
}

impl Stream {
    /// Take in `event`. Gives the answer once that is complete.
    fn event(&mut self, event: Event, pass: &impl Fn(Part)) -> Result<Option<Answer>, Failure> {
        let say = |thinking, text: &str| {
            if !text.is_empty() {
                let text = text.into();
                pass(Part::Text { thinking, text });
            }
        };
        let delta = event.delta.as_str().unwrap_or_default();
        match event.r#type.as_str() {
            "response.output_text.delta" | "response.refusal.delta" => say(false, delta),
            "response.reasoning_summary_text.delta" | "response.reasoning_text.delta" => {
                say(true, delta);
            }
            "response.reasoning_summary_part.added" if event.summary_index > 0 => {
                say(true, "\n\n");
            }
            "response.output_item.done" => {
                pass(Part::End);
                self.items.extend(kept(event.item));
            }
            kind @ ("response.completed" | "response.incomplete") => {
                let response = event.response;
                let truncated = kind == "response.incomplete";
                let reason = &response["incomplete_details"]["reason"];
                if truncated && reason != "max_output_tokens" {
                    let error = format!("the provider cut the answer short: {reason}");
                    return Err(Failure::Lasting(error));
                }
                return Ok(Some(Answer {
                    items: std::mem::take(&mut self.items),
                    tokens: response["usage"]["total_tokens"].as_u64(),
                    truncated,
                }));
            }
            "response.failed" | "error" => {
                let own = json!({"code":event.code, "message":event.message});
                let told = [&event.response["error"], &event.error, &own];
                let error = told.into_iter().find(|error| error["message"].is_string());
                let error = error.unwrap_or(&own);
                let message = error["message"].as_str().unwrap_or("the model failed");
                return Err(failure(error, message.into(), false));
            }
            _ => {}
        }
        Ok(None)
    }
}

/// What later requests need of the output item `item`. Its ID names nothing, as providers store
/// no answers, and some refuse it.
fn kept(mut item: Value) -> Option<Value> {
    match item["type"].as_str()? {
        "reasoning" => {
            let fields = item.as_object_mut()?;
            fields.remove("id");
            fields.remove("status");
            Some(item)
        }
        "message" => {
            let parts = item["content"].as_array()?.iter();
            let texts = parts.filter_map(|part| {
                let text = part["text"].as_str().or_else(|| part["refusal"].as_str())?;
                Some(json!({"type":"output_text", "text":text}))
            });
            let mut message = json!({"type":"message", "role":"assistant",
                "content":texts.collect::<Vec<_>>()});
            // Tells the model's comments on its work from its answer.
            if item["phase"].is_string() {
                message["phase"] = item["phase"].take();
            }
            Some(message)
        }
        "function_call" => Some(json!({"type":"function_call", "call_id":item["call_id"],
            "name":item["name"], "arguments":item["arguments"]})),
        _ => None,
    }
}
