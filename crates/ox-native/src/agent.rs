//! The agent process: it takes prompts, asks the model, runs the tools it calls and tells what
//! happens.

use std::collections::{HashMap, VecDeque};
use std::env;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Write};
use std::os::fd::AsFd;
use std::path::Path;
use std::sync::Arc;
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread;
use std::time::Duration;

use anyhow::{Context, Result};
use ox_harness::{Outcome, Usage};
use serde_json::{Map, Value, json};

use crate::conversation::{self, Answer, Conversation, Entry};
use crate::provider::{Addresses, Provider, Providers};
use crate::responses::{self, DELAYS, Part, Request};
use crate::system;
use crate::tools::{Called, Tools};
use crate::wire::{Command, Event, Model, Picture, Prompt, Question, Start};

/// Asks for the summary that replaces a conversation the model can soon read no longer.
const SUMMARIZE: &str = "\
The conversation so far will be replaced by the user's last message, word for word, followed by \
your summary. A model that sees only those and what comes after must be able to continue the work \
without asking the user to repeat anything.

Write the summary. Include:

- The user's requests and instructions, quoted where the exact words matter.
- What has been done: files read or changed, commands run, and their results.
- Decisions made and the reasons for them.
- The current state of the work and what remains to be done.
- Facts the work depends on: file paths, names, errors, and values.

Tool results that end in [cut] were shortened for this request only. You read them whole before, so \
what you said of them holds. If the work still needs more of one, say to call the tool again.

Leave out anything the rest of the work does not need. Write plain text, not a reply to the user. \
Do not call tools.";

/// What providers know questions outside any conversation by, in place of the conversation's ID.
const QUESTION: &str = "ox-question";

/// What reaches the agent.
enum Input {
    Command(Command),
    /// Commands ended, for this reason if not by the end of the input.
    Closed(Option<anyhow::Error>),
    /// Something came of the request with this number.
    Part(u64, Part),
    /// The request with this number ended.
    Answer(u64, Result<Answer, String>),
    /// A tool call ended, or all did if none is named, as the tool server is gone.
    Called(Option<Called>),
    Usage(Result<Usage, String>),
}

/// Why work ends before the model is done.
enum Stop {
    Work(Outcome),
    /// Ox is done with the agent.
    Agent(Option<anyhow::Error>),
}

impl From<anyhow::Error> for Stop {
    fn from(error: anyhow::Error) -> Self {
        Self::Work(Outcome::Failed(format!("{error:#}")))
    }
}

/// A tool call of the model.
struct Call {
    /// Its ID for Ox, unlike the model's never used before.
    id: String,
    /// Its ID for the model.
    provided: String,
    name: String,
    arguments: Result<Map<String, Value>, String>,
}

struct Agent<W> {
    output: W,
    inputs: Receiver<Input>,
    sender: Sender<Input>,
    providers: Arc<Providers>,
    delays: Arc<[Duration]>,
    models: Vec<Model>,
    model: Model,
    /// Empty if the model takes none.
    effort: String,
    /// The conversation's ID for the providers.
    id: String,
    conversation: Conversation,
    tools: Tools,
    instructions: String,
    /// What the user said since the last request, with its IDs.
    steers: VecDeque<(i64, Prompt)>,
    /// The number of the last request.
    serial: u64,
}

/// Serve Ox on the standard streams until the input ends.
///
/// # Errors
/// If a stream fails or the input isn't Ox's.
pub fn run() -> Result<()> {
    // `Stdin` has a buffer of its own, and its lock can't move to the thread that reads.
    let input = BufReader::new(File::from(io::stdin().as_fd().try_clone_to_owned()?));
    serve(input, io::stdout().lock(), &Addresses::default(), &DELAYS)
}

/// Serve the commands in `input`, with the providers at `addresses`, asking a model again after
/// each of `delays` when it fails.
pub fn serve(
    mut input: impl BufRead + Send + 'static,
    mut output: impl Write,
    addresses: &Addresses,
    delays: &[Duration],
) -> Result<()> {
    let mut line = String::new();
    input.read_line(&mut line)?;
    match serde_json::from_str(&line).context("invalid first command")? {
        Command::List(home) => {
            let event = match Providers::new(&home, addresses.clone()).models() {
                Ok(models) => Event::Models(models),
                Err(error) => Event::Unready(format!("{error:#}")),
            };
            write(&mut output, &event)
        }
        Command::Ask(question) => {
            let event = match answer(&question, addresses) {
                Ok(text) => Event::Answer(text),
                Err(error) => Event::Unready(format!("{error:#}")),
            };
            write(&mut output, &event)
        }
        Command::Start(start) => {
            let (sender, inputs) = mpsc::channel();
            let commands = sender.clone();
            thread::spawn(move || read(input, &commands));
            let providers = Providers::new(&start.home, addresses.clone());
            let agent = Agent::start(&start, output, (sender, inputs), providers, delays.into());
            agent?.map_or(Ok(()), Agent::serve)
        }
        _ => anyhow::bail!("the first command must start the agent"),
    }
}

/// What a small model answers to `question`, in one attempt at its least effort.
fn answer(question: &Question, addresses: &Addresses) -> Result<String> {
    let providers = Providers::new(&question.home, addresses.clone());
    let (provider, model) = providers.small(&question.model)?;
    let effort = model.efforts.first().map_or("", String::as_str);
    let prompt = Prompt {
        text: question.text.clone(),
        images: Vec::new(),
    };
    let request = Request {
        provider,
        conversation: QUESTION.into(),
        body: responses::body(
            provider,
            (&model.id, effort),
            QUESTION,
            &question.instructions,
            &[],
            &[conversation::message(&prompt, &model)],
        ),
    };
    let wanted = Arc::new(());
    let answer = responses::ask(&providers, &request, &[], &Arc::downgrade(&wanted), |_| {});
    Ok(answer.map_err(anyhow::Error::msg)?.text())
}

/// Pass on the commands in `input`.
fn read(input: impl BufRead, inputs: &Sender<Input>) {
    let commands = input
        .lines()
        .map(|line| anyhow::Ok(serde_json::from_str(&line?)?));
    for command in commands {
        let (input, last) = match command {
            Ok(command) => (Input::Command(command), false),
            Err(error) => (Input::Closed(Some(error)), true),
        };
        if inputs.send(input).is_err() || last {
            return;
        }
    }
    let _ = inputs.send(Input::Closed(None));
}

fn write(output: &mut impl Write, event: &Event) -> Result<()> {
    let mut line = serde_json::to_vec(event)?;
    line.push(b'\n');
    output.write_all(&line)?;
    output.flush()?;
    Ok(())
}

impl<W: Write> Agent<W> {
    /// Bring the agent up and tell so, or tell why it can't start, which gives none.
    fn start(
        start: &Start,
        mut output: W,
        (sender, inputs): (Sender<Input>, Receiver<Input>),
        providers: Providers,
        delays: Arc<[Duration]>,
    ) -> Result<Option<Self>> {
        let ended = sender.clone();
        let parts = || {
            let models = providers.models()?;
            let model = models
                .first()
                .context("your accounts offer no model")?
                .clone();
            let tools = Tools::start(&start.program, &start.args, move |called| {
                let _ = ended.send(Input::Called(called));
            })?;
            let directory = env::current_dir()?;
            let skills = start.skills.as_deref();
            let instructions = system::instructions(&directory, &tools.instructions, skills)?;
            let conversation = Conversation::open(&file(&start.home, start.session))?;
            anyhow::Ok((models, model, tools, instructions, conversation))
        };
        let (models, model, tools, instructions, conversation) = match parts() {
            Ok(parts) => parts,
            Err(error) => {
                write(&mut output, &Event::Unready(format!("{error:#}")))?;
                return Ok(None);
            }
        };
        let mut agent = Self {
            output,
            inputs,
            sender,
            providers: Arc::new(providers),
            delays,
            effort: model.effort.clone(),
            models,
            model,
            id: format!("ox-{}", start.session),
            conversation,
            tools,
            instructions,
            steers: VecDeque::new(),
            serial: 0,
        };
        agent.tell(&Event::Ready {
            models: agent.models.clone(),
            model: agent.model.id.clone(),
            effort: agent.effort.clone(),
        })?;
        agent.ask_usage()?;
        Ok(Some(agent))
    }

    fn tell(&mut self, event: &Event) -> Result<()> {
        write(&mut self.output, event)
    }

    /// Take prompts until the input ends.
    fn serve(mut self) -> Result<()> {
        loop {
            match self.inputs.recv()? {
                Input::Command(Command::Prompt(prompt)) => {
                    let outcome = match self.work(prompt) {
                        Ok(()) => Outcome::Completed,
                        Err(Stop::Work(outcome)) => outcome,
                        Err(Stop::Agent(error)) => return error.map_or(Ok(()), Err),
                    };
                    if matches!(outcome, Outcome::Failed(_)) {
                        self.conversation.add(Entry::Failed)?;
                    }
                    self.steers.clear();
                    self.tell(&Event::Finish(outcome))?;
                    self.ask_usage()?;
                }
                Input::Command(Command::Configure { model, effort }) => {
                    let mut models = self.models.iter();
                    let new = models.find(|offered| offered.id == model);
                    let new = new.with_context(|| format!("no model {model}"))?.clone();
                    let (before, _) = Provider::of(&self.model.id)?;
                    let (after, _) = Provider::of(&new.id)?;
                    self.model = new;
                    self.effort = effort;
                    self.tell(&Event::Configured)?;
                    if before != after {
                        self.ask_usage()?;
                    }
                }
                Input::Usage(usage) => self.tell(&Event::Usage(usage))?,
                Input::Closed(error) => return error.map_or(Ok(()), Err),
                Input::Called(None) => anyhow::bail!("the tool server ended"),
                // Steers and interrupts that crossed with the end of the work, which dropped them,
                // and what comes of work interrupted.
                _ => {}
            }
        }
    }

    /// Find out how much of the model's subscription is used.
    fn ask_usage(&self) -> Result<()> {
        let (provider, _) = Provider::of(&self.model.id)?;
        let (providers, sender) = (Arc::clone(&self.providers), self.sender.clone());
        thread::spawn(move || {
            if let Some(usage) = providers.usage(provider).transpose() {
                let usage = usage.map_err(|error| format!("{error:#}"));
                let _ = sender.send(Input::Usage(usage));
            }
        });
        Ok(())
    }

    /// What reaches the work next, besides steers, which wait for the next request.
    fn next(&mut self) -> Result<Input, Stop> {
        loop {
            match self.inputs.recv().context("no input")? {
                Input::Command(Command::Steer(id, prompt)) => self.steers.push_back((id, prompt)),
                Input::Command(Command::Interrupt) => return Err(Stop::Work(Outcome::Interrupted)),
                Input::Closed(error) => return Err(Stop::Agent(error)),
                Input::Called(None) => {
                    return Err(Stop::Agent(Some(anyhow::anyhow!("the tool server ended"))));
                }
                Input::Usage(usage) => self.tell(&Event::Usage(usage))?,
                input => return Ok(input),
            }
        }
    }

    /// Work on `prompt` until the model is done.
    fn work(&mut self, prompt: Prompt) -> Result<(), Stop> {
        self.conversation.add(Entry::Prompt(prompt))?;
        loop {
            // Leaves room for the answer and for what the tools return.
            if self.model.context > 0 && self.conversation.tokens() > self.model.context / 5 * 4 {
                self.summarize()?;
            }
            let input = self.conversation.input(&self.model, false);
            let answer = self.ask(&input, true)?;
            let calls: Vec<_> = answer.items.iter().filter_map(call).collect();
            self.conversation.add(Entry::Answer {
                model: self.model.id.clone(),
                items: answer.items,
                tokens: answer.tokens,
            })?;
            if let Some(tokens) = answer.tokens
                && self.model.context > 0
            {
                self.tell(&Event::Context(percent(tokens, self.model.context)))?;
            }
            if answer.truncated {
                return Err(Stop::Work(Outcome::Truncated));
            }
            self.run(&calls)?;
            if self.steers.is_empty() && calls.is_empty() {
                return Ok(());
            }
            while let Some((id, prompt)) = self.steers.pop_front() {
                self.conversation.add(Entry::Prompt(prompt))?;
                self.tell(&Event::Taken(id))?;
            }
        }
    }

    /// Ask the model to continue `input`, telling what it says if it is `shown`.
    fn ask(&mut self, input: &[Value], shown: bool) -> Result<Answer, Stop> {
        let (provider, model) = Provider::of(&self.model.id)?;
        let model = (model, &*self.effort);
        let request = Request {
            provider,
            conversation: self.id.clone(),
            body: responses::body(
                provider,
                model,
                &self.id,
                &self.instructions,
                &self.tools.list,
                input,
            ),
        };
        self.serial += 1;
        let serial = self.serial;
        // The request ends soon after this does.
        let wanted = Arc::new(());
        let (still, providers) = (Arc::downgrade(&wanted), Arc::clone(&self.providers));
        let (sender, delays) = (self.sender.clone(), Arc::clone(&self.delays));
        thread::spawn(move || {
            let pass = |part| {
                let _ = sender.send(Input::Part(serial, part));
            };
            let answer = responses::ask(&providers, &request, &delays, &still, pass);
            let _ = sender.send(Input::Answer(serial, answer));
        });
        let mut said = String::new();
        let stop = loop {
            match self.next() {
                Ok(Input::Part(of, part)) if of == serial && shown => {
                    self.tell(&match part {
                        Part::Text { thinking, text } => {
                            if !thinking {
                                said.push_str(&text);
                            }
                            Event::Text { thinking, text }
                        }
                        Part::End => Event::TextEnd,
                        Part::Retry => {
                            said.clear();
                            Event::Retry
                        }
                    })?;
                }
                Ok(Input::Answer(of, answer)) if of == serial => match answer {
                    Ok(answer) => return Ok(answer),
                    Err(error) => break Stop::Work(Outcome::Failed(error)),
                },
                Ok(_) => {}
                Err(stop) => break stop,
            }
        };
        // The user has read it, so the model must know of it.
        if !said.is_empty() {
            let content = json!([{"type":"output_text", "text":said}]);
            self.conversation.add(Entry::Answer {
                model: self.model.id.clone(),
                items: vec![json!({"type":"message", "role":"assistant", "content":content})],
                tokens: None,
            })?;
        }
        Err(stop)
    }

    /// Run `calls` in order, those that change nothing side by side.
    fn run(&mut self, calls: &[Call]) -> Result<(), Stop> {
        for Call {
            id,
            name,
            arguments,
            ..
        } in calls
        {
            self.tell(&Event::Call {
                id: id.clone(),
                name: name.clone(),
                arguments: arguments.clone().unwrap_or_default().into(),
            })?;
        }
        let side_by_side =
            |a: &Call, b: &Call| self.tools.reads(&a.name) && self.tools.reads(&b.name);
        let groups: Vec<_> = calls.chunk_by(side_by_side).collect();
        for group in groups {
            let mut running = HashMap::new();
            for call in group {
                match &call.arguments {
                    Ok(arguments) => {
                        self.tell(&Event::CallStarted(call.id.clone()))?;
                        let serial = self.tools.call(&call.id, &call.name, arguments.clone());
                        running.insert(serial, call);
                    }
                    Err(error) => {
                        let error = format!("The arguments are not a JSON object: {error}");
                        self.ended(call, error, Vec::new(), true)?;
                    }
                }
            }
            while !running.is_empty() {
                let input = match self.next() {
                    Ok(input) => input,
                    Err(stop) => {
                        self.tools.cancel();
                        return Err(stop);
                    }
                };
                if let Input::Called(Some(called)) = input
                    && let Some(call) = running.remove(&called.serial)
                {
                    self.ended(call, called.text, called.images, called.failed)?;
                }
            }
        }
        Ok(())
    }

    /// Give the model what `call` returned, and tell so.
    fn ended(
        &mut self,
        call: &Call,
        text: String,
        images: Vec<Picture>,
        failed: bool,
    ) -> Result<()> {
        self.conversation.add(Entry::Output {
            call: call.provided.clone(),
            text: if failed {
                format!("Failed: {text}")
            } else {
                text.clone()
            },
            images,
        })?;
        let id = call.id.clone();
        self.tell(&Event::CallEnded { id, text, failed })
    }

    /// Replace the conversation by a summary.
    fn summarize(&mut self) -> Result<(), Stop> {
        // It can have grown past what the model reads, or the model can be another.
        let cut = self.conversation.tokens() > self.model.context / 20 * 19;
        let mut input = self.conversation.input(&self.model, cut);
        let ask = Prompt {
            text: SUMMARIZE.into(),
            images: Vec::new(),
        };
        input.push(conversation::message(&ask, &self.model));
        let text = self.ask(&input, false)?.text();
        if text.trim().is_empty() {
            let error = "the model gave no summary of the conversation, which is too long to go on";
            return Err(Stop::Work(Outcome::Failed(error.into())));
        }
        let prompt = self.conversation.prompt();
        self.conversation.add(Entry::Summary { text, prompt })?;
        Ok(())
    }
}

/// Delete the conversation of `session` from `home`.
///
/// # Errors
/// The file can't be deleted.
pub fn delete(home: &Path, session: i64) -> std::io::Result<()> {
    match std::fs::remove_file(file(home, session)) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

/// The file with the conversation of `session`.
fn file(home: &Path, session: i64) -> std::path::PathBuf {
    home.join("sessions").join(format!("{session}.jsonl"))
}

/// `tokens` as a percentage of `window`, to the nearest whole one.
fn percent(tokens: u64, window: u64) -> u32 {
    let percent = tokens.saturating_mul(100).saturating_add(window / 2) / window;
    u32::try_from(percent).unwrap_or(u32::MAX)
}

/// The tool call that `item` is, if it is one.
fn call(item: &Value) -> Option<Call> {
    let arguments = item["arguments"].as_str()?.trim();
    // Models leave them out for a tool that needs none.
    let arguments = if arguments.is_empty() {
        "{}"
    } else {
        arguments
    };
    Some(Call {
        id: uuid::Uuid::new_v4().to_string(),
        provided: item["call_id"].as_str()?.into(),
        name: item["name"].as_str()?.into(),
        arguments: serde_json::from_str(arguments).map_err(|error| error.to_string()),
    })
}
