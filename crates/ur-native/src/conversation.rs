//! A session's conversation as the model gets it, in a file that only grows.

use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::Path;

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::wire::{Model, Picture, Prompt};

/// A model's answer to one request.
#[derive(Debug)]
pub struct Answer {
    /// Its output items, as later requests repeat them.
    pub items: Vec<Value>,
    /// The tokens of the request and the answer, if the provider told.
    pub tokens: Option<u64>,
    /// Whether it reached the output limit.
    pub truncated: bool,
}

impl Answer {
    /// What it says, without its thoughts.
    pub fn text(&self) -> String {
        let messages = self.items.iter().filter(|item| item["type"] == "message");
        let parts =
            messages.flat_map(|message| message["content"].as_array().into_iter().flatten());
        parts.filter_map(|part| part["text"].as_str()).collect()
    }
}

/// One step of a conversation.
#[derive(Debug, Serialize, Deserialize)]
pub enum Entry {
    Prompt(Prompt),
    Answer {
        /// The model that gave it. Only that one can read its thoughts.
        model: String,
        items: Vec<Value>,
        tokens: Option<u64>,
    },
    /// What the tool call with this ID, as the model gave it, returned.
    Output {
        call: String,
        text: String,
        /// Conversations saved before tools returned any lack them.
        #[serde(default)]
        images: Vec<Picture>,
    },
    /// The work ended as a request failed, maybe for an image a tool returned since the last
    /// answer. The model gets those no more, or every later request could fail too.
    Failed,
    /// Replaces all before it.
    Summary {
        text: String,
        /// The last prompt before it.
        prompt: Prompt,
    },
}

/// The characters of each tool output that a conversation too long to read keeps.
const CUT: usize = 2_000;

/// About how many tokens an image takes.
const IMAGE_TOKENS: usize = 1_500;

#[derive(Debug)]
pub struct Conversation {
    file: File,
    /// Its entries from the last summary on.
    entries: Vec<Entry>,
}

impl Conversation {
    /// The conversation in the file at `path`, which need not exist.
    pub fn open(path: &Path) -> Result<Self> {
        fs::create_dir_all(path.parent().context("a conversation needs a directory")?)?;
        let file = (OpenOptions::new().read(true).append(true).create(true)).open(path)?;
        let mut entries = Vec::new();
        for line in BufReader::new(&file).lines() {
            push(&mut entries, serde_json::from_str(&line?)?);
        }
        Ok(Self { file, entries })
    }

    pub fn add(&mut self, entry: Entry) -> Result<()> {
        let mut line = serde_json::to_vec(&entry)?;
        line.push(b'\n');
        self.file
            .write_all(&line)
            .context("saving the conversation")?;
        push(&mut self.entries, entry);
        Ok(())
    }

    /// The last prompt.
    pub fn prompt(&self) -> Prompt {
        let mut latest = self.entries.iter().rev();
        let prompt = latest.find_map(|entry| match entry {
            Entry::Prompt(prompt) | Entry::Summary { prompt, .. } => Some(prompt.clone()),
            _ => None,
        });
        prompt.unwrap_or_default()
    }

    /// About how many tokens it has: what the last answer told, and a guess for what came since.
    pub fn tokens(&self) -> u64 {
        let mut guess = 0;
        for entry in self.entries.iter().rev() {
            guess += match entry {
                Entry::Answer {
                    tokens: Some(tokens),
                    ..
                } => return tokens + guess,
                Entry::Answer { items, .. } => {
                    items.iter().map(|item| item.to_string().len() / 4).sum()
                }
                Entry::Prompt(prompt) => size(prompt),
                Entry::Output { text, images, .. } => text.len() / 4 + images.len() * IMAGE_TOKENS,
                Entry::Failed => 0,
                Entry::Summary { text, prompt } => text.len() / 4 + size(prompt),
            } as u64;
        }
        guess
    }

    /// The input that gives `model` the conversation, with long tool outputs `cut`, and the images
    /// of tools left out, if asked.
    pub fn input(&self, model: &Model, cut: bool) -> Vec<Value> {
        let mut input = Vec::new();
        // Each call needs an output, which one that work ended in lacks.
        let mut open: Vec<String> = Vec::new();
        // Some providers drop images in an output, so once every call has its output, messages
        // bring them, each with what its call said, as calls can end in any order.
        let mut seen: Vec<Prompt> = Vec::new();
        for entry in &self.entries {
            if !matches!(entry, Entry::Output { .. }) {
                close(&mut input, &mut open);
                input.extend(seen.drain(..).map(|images| message(&images, model)));
            }
            match entry {
                Entry::Prompt(prompt) => input.push(message(prompt, model)),
                Entry::Answer {
                    model: by, items, ..
                } => {
                    let same = *by == model.id;
                    let readable = items
                        .iter()
                        .filter(|item| same || item["type"] != "reasoning");
                    input.extend(readable.cloned());
                    let calls = items.iter().filter_map(|item| item["call_id"].as_str());
                    open.extend(calls.map(Into::into));
                }
                Entry::Output { call, text, images } => {
                    open.retain(|open| open != call);
                    let text = match text.char_indices().nth(CUT) {
                        Some((end, _)) if cut => &format!("{}\n[cut]", &text[..end]),
                        _ if cut && !images.is_empty() => &format!("{text}\n[cut]"),
                        _ => text,
                    };
                    input.push(output(call, text));
                    if !cut && !images.is_empty() {
                        seen.push(Prompt {
                            text: format!("[From a tool you called, not from the user.] {text}"),
                            images: images.clone(),
                        });
                    }
                }
                Entry::Failed => {}
                Entry::Summary { text, prompt } => {
                    // Last, or the model takes the prompt for a new one and begins it again.
                    let summary = format!(
                        "The conversation up to here was replaced by this summary, except for the \
                         user's last message, which is above:\n\n{text}\n\n\
                         Continue from where the summary ends. Do not repeat what it says is done."
                    );
                    let summary = Prompt {
                        text: summary,
                        images: Vec::new(),
                    };
                    input.extend([message(prompt, model), message(&summary, model)]);
                }
            }
        }
        close(&mut input, &mut open);
        input.extend(seen.iter().map(|images| message(images, model)));
        input
    }
}

fn push(entries: &mut Vec<Entry>, entry: Entry) {
    match entry {
        Entry::Summary { .. } => entries.clear(),
        Entry::Failed => {
            let since = entries.iter_mut().rev();
            for entry in since.take_while(|entry| !matches!(entry, Entry::Answer { .. })) {
                if let Entry::Output { text, images, .. } = entry
                    && !images.is_empty()
                {
                    images.clear();
                    text.push_str(
                        "\n[Left out, as the request with it failed. Call again to see it.]",
                    );
                }
            }
        }
        _ => {}
    }
    entries.push(entry);
}

fn size(prompt: &Prompt) -> usize {
    prompt.text.len() / 4 + prompt.images.len() * IMAGE_TOKENS
}

/// Give the calls `open` an output.
fn close(input: &mut Vec<Value>, open: &mut Vec<String>) {
    let ended = "Interrupted. It may have run in part.";
    input.extend(open.drain(..).map(|call| output(&call, ended)));
}

fn output(call: &str, text: &str) -> Value {
    json!({"type":"function_call_output", "call_id":call, "output":text})
}

/// The message that gives `model` a prompt.
pub fn message(prompt: &Prompt, model: &Model) -> Value {
    let images = prompt.images.iter().map(|image| {
        if !model.images {
            return json!({"type":"input_text",
                "text":"[An image was attached here, which you can’t see.]"});
        }
        let kind = json!(image.media_type);
        let kind = kind.as_str().expect("an image type is a string");
        json!({"type":"input_image", "detail":"auto",
            "image_url":format!("data:{kind};base64,{}", image.base64)})
    });
    let text = !prompt.text.trim().is_empty() || prompt.images.is_empty();
    let text = text.then(|| json!({"type":"input_text", "text":prompt.text}));
    json!({"type":"message", "role":"user", "content":images.chain(text).collect::<Vec<_>>()})
}
