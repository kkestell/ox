//! The providers of models, each reached with the user's account there.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::thread;

use anyhow::{Context, Result, ensure};
use ox_harness::Usage;
use rustix::termios::{LocalModes, OptionalActions, isatty, tcgetattr, tcsetattr};
use ureq::Agent;

use crate::accounts::{Accounts, Vault};
use crate::wire::Model;
use crate::{chatgpt, http, opencode, openrouter};

/// A provider of models.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Provider {
    ChatGpt,
    OpenCodeGo,
    OpenRouter,
}

impl Provider {
    /// Every provider, the one to prefer first.
    const ALL: [Self; 3] = [Self::ChatGpt, Self::OpenCodeGo, Self::OpenRouter];

    /// Its ID, which the IDs of its models begin with.
    const fn id(self) -> &'static str {
        match self {
            Self::ChatGpt => "chatgpt",
            Self::OpenCodeGo => "opencode-go",
            Self::OpenRouter => "openrouter",
        }
    }

    const fn name(self) -> &'static str {
        match self {
            Self::ChatGpt => "ChatGPT",
            Self::OpenCodeGo => "OpenCode Go",
            Self::OpenRouter => "OpenRouter",
        }
    }

    /// The provider of the model `id`, and its own ID for that.
    pub fn of(id: &str) -> Result<(Self, &str)> {
        let (provider, model) = id.split_once('/').context("a model without a provider")?;
        let mut all = Self::ALL.into_iter();
        let provider = all.find(|known| known.id() == provider);
        Ok((provider.context("an unknown provider")?, model))
    }

    fn has_account(self, accounts: &Accounts) -> bool {
        match self {
            Self::ChatGpt => accounts.chatgpt.is_some(),
            Self::OpenCodeGo => accounts.opencode_go.is_some(),
            Self::OpenRouter => accounts.openrouter.is_some(),
        }
    }
}

/// The efforts that models run at, from the least.
pub const EFFORTS: [&str; 7] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

/// The effort to run a model that takes `efforts` at unless told another: its provider's
/// `default`, or one in the middle.
pub fn effort(efforts: &[String], default: Option<String>) -> String {
    let middle = ["medium", "high"].map(|level| Some(level.into()));
    let mut levels = [default].into_iter().chain(middle).flatten();
    let level = levels.find(|level| efforts.contains(level));
    level
        .or_else(|| efforts.first().cloned())
        .unwrap_or_default()
}

/// What the IDs of `OpenAI`'s small models contain, which every provider offers. They cost about a
/// hundredth of what its largest do.
const SMALL: &str = "-luna";

/// The addresses of the providers.
#[derive(Clone, Debug)]
pub struct Addresses {
    /// `OpenAI`'s sign-in.
    pub auth: String,
    pub chatgpt: String,
    pub opencode: String,
    pub openrouter: String,
}

impl Default for Addresses {
    fn default() -> Self {
        Self {
            auth: "https://auth.openai.com".into(),
            chatgpt: "https://chatgpt.com/backend-api".into(),
            opencode: "https://opencode.ai/inference/go".into(),
            openrouter: "https://openrouter.ai/api/v1".into(),
        }
    }
}

/// Reaches the providers with the user's accounts.
#[derive(Clone, Debug)]
pub struct Providers {
    pub client: Agent,
    addresses: Addresses,
    vault: Vault,
    /// Where the last list of each provider's models is kept.
    lists: PathBuf,
}

impl Providers {
    pub fn new(home: &Path, addresses: Addresses) -> Self {
        Self {
            client: http::client(),
            addresses,
            vault: Vault::new(home),
            lists: home.join("models"),
        }
    }

    /// Where `provider` runs models, and the headers to send it in the conversation `id`.
    pub fn endpoint(&self, provider: Provider, id: &str) -> Result<(String, Vec<Header>)> {
        let mut headers = self.headers(provider)?;
        let (base, session) = match provider {
            Provider::ChatGpt => {
                headers.push(("OpenAI-Beta", "responses=experimental".into()));
                (
                    self.addresses.chatgpt.clone() + chatgpt::CODEX,
                    "session-id",
                )
            }
            Provider::OpenCodeGo => (
                self.addresses.opencode.clone() + "/openai/v1",
                "x-opencode-session",
            ),
            Provider::OpenRouter => (self.addresses.openrouter.clone(), "x-session-id"),
        };
        headers.push((session, id.into()));
        Ok((base + "/responses", headers))
    }

    /// The headers that tell `provider` whose account to use.
    fn headers(&self, provider: Provider) -> Result<Vec<Header>> {
        let key = match provider {
            Provider::ChatGpt => {
                let login = chatgpt::access(&self.vault, &self.client, &self.addresses.auth)?;
                return Ok(chatgpt::headers(&login));
            }
            Provider::OpenCodeGo => self.vault.read()?.opencode_go,
            Provider::OpenRouter => self.vault.read()?.openrouter,
        };
        let key = key.with_context(|| format!("no API key for {}", provider.name()))?;
        Ok(vec![("Authorization", format!("Bearer {key}"))])
    }

    /// The models of every provider the user has an account with.
    pub fn models(&self) -> Result<Vec<Model>> {
        let accounts = self.vault.read()?;
        let providers = Provider::ALL
            .into_iter()
            .filter(|provider| provider.has_account(&accounts));
        let lists: Vec<_> = thread::scope(|scope| {
            let asked: Vec<_> = providers
                .map(|provider| (provider, scope.spawn(move || self.list(provider))))
                .collect();
            let answered = asked.into_iter().map(|(provider, list)| {
                let list = list.join().expect("listing models doesn’t panic")?;
                Ok((provider, list))
            });
            answered.collect::<Result<_>>()
        })?;
        ensure!(
            !lists.is_empty(),
            "Ox has no account to run models on. Run `oxd login chatgpt`, `oxd login opencode-go` \
             or `oxd login openrouter`"
        );
        let names: Vec<_> = (lists.iter().flat_map(|(_, list)| list))
            .map(|model| model.name.clone())
            .collect();
        let models = lists.into_iter().flat_map(|(provider, list)| {
            let names = &names;
            list.into_iter().map(move |mut model| {
                // Providers can offer the same model.
                if names.iter().filter(|name| **name == model.name).count() > 1 {
                    model.name = format!("{} · {}", model.name, provider.name());
                }
                model.id = format!("{}/{}", provider.id(), model.id);
                model
            })
        });
        Ok(models.collect())
    }

    /// The provider of the model `id` and a small model it offers, or if it offers none, that one.
    pub fn small(&self, id: &str) -> Result<(Provider, Model)> {
        let (provider, id) = Provider::of(id)?;
        let mut models = self.list(provider)?;
        let small = models.iter().position(|model| model.id.contains(SMALL));
        let small = small.or_else(|| models.iter().position(|model| model.id == id));
        let small = small.with_context(|| format!("no model {id}"))?;
        Ok((provider, models.swap_remove(small)))
    }

    /// The models of `provider`, or while it doesn't answer, those it last listed: a session must
    /// not move to another model for that.
    fn list(&self, provider: Provider) -> Result<Vec<Model>> {
        let kept = self.lists.join(format!("{}.json", provider.id()));
        match self.ask_models(provider) {
            Ok(models) => {
                fs::create_dir_all(&self.lists)?;
                // Agents that start together write the same.
                let new = self.lists.join(uuid::Uuid::new_v4().to_string());
                fs::write(&new, serde_json::to_vec(&models)?)?;
                fs::rename(new, kept)?;
                Ok(models)
            }
            Err(error) => match fs::read(kept) {
                Ok(models) => Ok(serde_json::from_slice(&models)?),
                Err(_) => Err(error.context(format!("listing the models of {}", provider.name()))),
            },
        }
    }

    fn ask_models(&self, provider: Provider) -> Result<Vec<Model>> {
        let get = |url: String| http::get(&self.client, &url, &self.headers(provider)?);
        match provider {
            Provider::ChatGpt => {
                chatgpt::models(get(self.addresses.chatgpt.clone() + chatgpt::MODELS)?)
            }
            Provider::OpenCodeGo => {
                opencode::models(get(self.addresses.opencode.clone() + "/v1/models")?)
            }
            Provider::OpenRouter => {
                openrouter::models(get(self.addresses.openrouter.clone() + "/models")?)
            }
        }
    }

    /// How much of the subscription with `provider` is used, if it is one.
    pub fn usage(&self, provider: Provider) -> Result<Option<Usage>> {
        let get = |url: String| http::get(&self.client, &url, &self.headers(provider)?);
        let limits = match provider {
            Provider::ChatGpt => {
                chatgpt::limits(get(self.addresses.chatgpt.clone() + "/wham/usage")?)?
            }
            Provider::OpenCodeGo => {
                opencode::limits(get(self.addresses.opencode.clone() + "/v1/usage")?)?
            }
            Provider::OpenRouter => return Ok(None),
        };
        Ok(Some(Usage {
            harness: crate::ID.into(),
            models: format!("{}/", provider.id()),
            limits,
        }))
    }
}

/// A header's name and value.
pub type Header = (&'static str, String);

/// The same providers as for model discovery, including those not yet signed in.
#[must_use]
pub fn providers() -> Vec<ox_harness::Provider> {
    Provider::ALL
        .into_iter()
        .map(|provider| ox_harness::Provider {
            id: provider.id(),
            name: provider.name(),
            login: match provider {
                Provider::ChatGpt => |home| login(home, Provider::ChatGpt),
                Provider::OpenCodeGo => |home| login(home, Provider::OpenCodeGo),
                Provider::OpenRouter => |home| login(home, Provider::OpenRouter),
            },
        })
        .collect()
}

fn login(home: &Path, provider: Provider) -> Result<()> {
    let addresses = Addresses::default();
    let client = http::client();
    let vault = Vault::new(home);
    match provider {
        Provider::ChatGpt => {
            let login = chatgpt::sign_in(&client, &addresses.auth)?;
            vault.update(|accounts| {
                accounts.chatgpt = Some(login);
                Ok(())
            })?;
        }
        Provider::OpenCodeGo => {
            let key = ask_key(provider)?;
            check(&client, &(addresses.opencode + "/v1/usage"), &key)?;
            vault.update(|accounts| {
                accounts.opencode_go = Some(key);
                Ok(())
            })?;
        }
        Provider::OpenRouter => {
            let key = ask_key(provider)?;
            check(&client, &(addresses.openrouter + "/key"), &key)?;
            vault.update(|accounts| {
                accounts.openrouter = Some(key);
                Ok(())
            })?;
        }
    }
    println!("Ox can now use {}.", provider.name());
    Ok(())
}

/// Check that `key` opens `url`.
fn check(client: &Agent, url: &str, key: &str) -> Result<()> {
    http::get(client, url, &[("Authorization", format!("Bearer {key}"))]).map(drop)
}

/// Ask for the API key of `provider`, without showing it on the terminal.
fn ask_key(provider: Provider) -> Result<String> {
    print!("{} API key: ", provider.name());
    io::stdout().flush()?;
    let stdin = io::stdin();
    let shown = if isatty(&stdin) {
        Some(tcgetattr(&stdin)?)
    } else {
        None
    };
    if let Some(shown) = &shown {
        let mut hidden = shown.clone();
        hidden.local_modes.remove(LocalModes::ECHO);
        tcsetattr(&stdin, OptionalActions::Now, &hidden)?;
    }
    let mut key = String::new();
    let read = stdin.read_line(&mut key);
    if let Some(shown) = &shown {
        tcsetattr(&stdin, OptionalActions::Now, shown)?;
        println!();
    }
    read?;
    let key = key.trim();
    ensure!(!key.is_empty(), "no API key");
    Ok(key.into())
}
