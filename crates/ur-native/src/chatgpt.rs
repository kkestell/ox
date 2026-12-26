//! `ChatGPT`: signing in, the models a subscription offers and how much of it is used.

use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::process::Command;

use anyhow::{Context, Result, bail, ensure};
use base64::Engine;
use base64::prelude::BASE64_URL_SAFE_NO_PAD;
use graviola::hashing::{Hash, Sha256};
use jiff::Timestamp;
use percent_encoding::percent_decode_str;
use serde::Deserialize;
use serde_json::Value;
use ur_harness::{Expiry, Reset, Resets, UsageLimit};
use ureq::Agent;

use crate::accounts::{ChatGpt, Vault};
use crate::http;
use crate::provider::effort;
use crate::wire::Model;

/// The Codex CLI's OAuth client, whose tokens run models on a `ChatGPT` subscription.
const CLIENT: &str = "app_EMoamEEZ73f0CkXaXp7hrann";

/// Where that client lets the browser return to, and where to listen for it.
const REDIRECT: &str = "http://localhost:1455/auth/callback";
const LISTEN: &str = "127.0.0.1:1455";

/// Where models run, below `ChatGPT`'s own address.
pub const CODEX: &str = "/codex";

/// The version of the Codex CLI to list models for, above any there is so that none is left out.
pub const MODELS: &str = "/codex/models?client_version=99.0.0";

/// Where the resets that the user can claim are listed.
pub const RESETS: &str = "/wham/rate-limit-reset-credits";

/// The efforts that models run at. The list of models also has modes of `OpenAI`'s own agent among
/// them, such as `ultra`, which models refuse.
const EFFORTS: [&str; 7] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

/// Seconds before a token expires to renew it, so none expires during a request.
const MARGIN: u64 = 60;

/// Text no one can guess.
fn random() -> Result<String> {
    let mut bytes = [0; 32];
    graviola::random::fill(&mut bytes)
        .ok()
        .context("no random numbers")?;
    Ok(BASE64_URL_SAFE_NO_PAD.encode(bytes))
}

/// Sign in through the browser. `auth` is the address of `OpenAI`'s sign-in.
pub fn sign_in(client: &Agent, auth: &str) -> Result<ChatGpt> {
    let (verifier, state) = (random()?, random()?);
    let challenge = BASE64_URL_SAFE_NO_PAD.encode(Sha256::hash(verifier.as_bytes()));
    let listener = TcpListener::bind(LISTEN).with_context(|| {
        format!("listening on {LISTEN} for the browser. Is another sign-in to ChatGPT under way?")
    })?;
    let page = format!(
        "{auth}/oauth/authorize?response_type=code&client_id={CLIENT}\
         &redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback\
         &scope=openid%20profile%20email%20offline_access&code_challenge={challenge}\
         &code_challenge_method=S256&state={state}&id_token_add_organizations=true\
         &codex_cli_simplified_flow=true&originator={}",
        crate::ID
    );
    println!("Sign in to ChatGPT in your browser:\n\n{page}\n");
    let open = if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    // The user can open the page printed.
    let _ = Command::new(open).arg(&page).status();
    let code = loop {
        let (stream, _) = listener.accept()?;
        if let Some(code) = callback(&stream, &state)? {
            break code;
        }
    };
    let form = [
        ("grant_type", "authorization_code"),
        ("client_id", CLIENT),
        ("code", &code),
        ("code_verifier", &verifier),
        ("redirect_uri", REDIRECT),
    ];
    tokens(client, auth, &form, None)
}

/// Answer the browser's request in `stream`. Gives the code it brings, or nothing if it is not
/// the return from the sign-in `state` names.
pub fn callback(stream: &TcpStream, state: &str) -> Result<Option<String>> {
    let mut line = String::new();
    let mut reader = BufReader::new(stream);
    // A browser can open connections it doesn't use.
    if reader.read_line(&mut line).is_err() {
        return Ok(None);
    }
    let path = line.split(' ').nth(1).unwrap_or_default();
    let query = path.strip_prefix("/auth/callback?").unwrap_or_default();
    let value = |name: &str| {
        let mut pairs = query.split('&').filter_map(|pair| pair.split_once('='));
        let (_, value) = pairs.find(|(key, _)| *key == name)?;
        Some(percent_decode_str(value).decode_utf8_lossy().into_owned())
    };
    let ours = value("state").as_deref() == Some(state);
    let code = value("code").filter(|_| ours);
    let (status, text) = match code {
        Some(_) => ("200 OK", "Signed in. You can close this tab."),
        None => ("400 Bad Request", "This is not the sign-in Ur waits for."),
    };
    let length = text.len();
    // The code counts even if the browser is gone.
    let _ = write!(
        &*stream,
        "HTTP/1.1 {status}\r\nContent-Type: text/plain\r\nContent-Length: {length}\r\n\
         Connection: close\r\n\r\n{text}"
    );
    if ours && let Some(error) = value("error") {
        bail!("ChatGPT refused the sign-in: {error}");
    }
    Ok(code)
}

/// Get tokens for `form`. `refresh` is the refresh token to keep if no new one comes.
fn tokens(
    client: &Agent,
    auth: &str,
    form: &[(&str, &str)],
    refresh: Option<&str>,
) -> Result<ChatGpt> {
    #[derive(Deserialize)]
    struct Tokens {
        access_token: String,
        refresh_token: Option<String>,
        expires_in: u64,
    }
    let answer = http::post_form(client, &format!("{auth}/oauth/token"), form)?;
    let tokens = Tokens::deserialize(answer).context("invalid ChatGPT tokens")?;
    let refresh = tokens.refresh_token.or_else(|| refresh.map(Into::into));
    Ok(ChatGpt {
        account: account(&tokens.access_token).context("the ChatGPT token names no account")?,
        access: tokens.access_token,
        refresh: refresh.context("ChatGPT gave no refresh token")?,
        expires: now() + tokens.expires_in,
    })
}

/// The account in the claims of the token `access`.
fn account(access: &str) -> Option<String> {
    let claims = BASE64_URL_SAFE_NO_PAD.decode(access.split('.').nth(1)?);
    let claims: Value = serde_json::from_slice(&claims.ok()?).ok()?;
    let account = claims["https://api.openai.com/auth"]["chatgpt_account_id"].as_str();
    account.map(Into::into)
}

fn now() -> u64 {
    Timestamp::now().as_second().unsigned_abs()
}

/// The sign-in in `vault`, renewed if it is about to expire. Processes renew it one at a time,
/// as each refresh token works once.
pub fn access(vault: &Vault, client: &Agent, auth: &str) -> Result<ChatGpt> {
    const MISSING: &str = "you are not signed in to ChatGPT. Run `urd login chatgpt`";
    let fresh = |login: &ChatGpt| login.expires > now() + MARGIN;
    let login = vault.read()?.chatgpt.context(MISSING)?;
    if fresh(&login) {
        return Ok(login);
    }
    vault.update(|accounts| {
        let login = accounts.chatgpt.as_mut().context(MISSING)?;
        if !fresh(login) {
            let form = [
                ("grant_type", "refresh_token"),
                ("client_id", CLIENT),
                ("refresh_token", &login.refresh),
            ];
            *login = tokens(client, auth, &form, Some(&login.refresh)).context(
                "renewing the ChatGPT sign-in. If this repeats, run `urd login chatgpt`",
            )?;
        }
        Ok(login.clone())
    })
}

/// The headers that identify `login`.
pub fn headers(login: &ChatGpt) -> Vec<(&'static str, String)> {
    vec![
        ("Authorization", format!("Bearer {}", login.access)),
        ("chatgpt-account-id", login.account.clone()),
        ("originator", crate::ID.into()),
    ]
}

/// The models in the answer to [`MODELS`], in its order.
pub fn models(answer: Value) -> Result<Vec<Model>> {
    #[derive(Deserialize)]
    struct Answer {
        models: Vec<Listed>,
    }
    #[derive(Deserialize)]
    struct Listed {
        slug: String,
        display_name: String,
        visibility: String,
        context_window: Option<u64>,
        #[serde(default)]
        supported_reasoning_levels: Vec<Level>,
        default_reasoning_level: Option<String>,
        /// Absent for models that read text and images.
        input_modalities: Option<Vec<String>>,
    }
    #[derive(Deserialize)]
    struct Level {
        effort: String,
    }
    let answer = Answer::deserialize(answer).context("invalid ChatGPT models")?;
    let shown = answer
        .models
        .into_iter()
        .filter(|model| model.visibility == "list");
    let models = shown.map(|model| {
        let levels = model.supported_reasoning_levels.into_iter();
        let efforts = levels.map(|level| level.effort);
        let efforts: Vec<_> = efforts
            .filter(|effort| EFFORTS.contains(&&**effort))
            .collect();
        Model {
            id: model.slug,
            name: model.display_name,
            effort: effort(&efforts, model.default_reasoning_level),
            efforts,
            context: model.context_window.unwrap_or_default(),
            images: (model.input_modalities).is_none_or(|kinds| kinds.iter().any(|k| k == "image")),
        }
    });
    Ok(models.collect())
}

/// The subscription's limits, in an answer about its usage.
pub fn limits(answer: Value) -> Result<Vec<UsageLimit>> {
    #[derive(Deserialize)]
    struct Answer {
        rate_limit: Windows,
    }
    #[derive(Deserialize)]
    struct Windows {
        primary_window: Option<Window>,
        secondary_window: Option<Window>,
    }
    #[derive(Deserialize)]
    struct Window {
        limit_window_seconds: u64,
        used_percent: u32,
        reset_at: u64,
    }
    let windows = Answer::deserialize(answer)
        .context("invalid ChatGPT usage")?
        .rate_limit;
    let windows = [windows.primary_window, windows.secondary_window];
    let limits: Vec<_> = (windows.into_iter().flatten())
        .map(|window| UsageLimit {
            seconds: window.limit_window_seconds,
            used: window.used_percent,
            resets: window.reset_at * 1000,
        })
        .collect();
    ensure!(!limits.is_empty(), "ChatGPT told no usage");
    Ok(limits)
}

/// The resets that the user can claim, in the `answer` to [`RESETS`].
pub fn resets(answer: Result<Value>) -> Resets {
    let (offers, failure) = match answer.and_then(offers) {
        Ok(offers) => (offers, None),
        Err(error) => (Vec::new(), Some(format!("{error:#}"))),
    };
    Resets {
        subscription: "ChatGPT".into(),
        page: "https://chatgpt.com/codex/settings/usage".into(),
        offers,
        failure,
    }
}

fn offers(answer: Value) -> Result<Vec<Reset>> {
    #[derive(Deserialize)]
    struct Answer {
        credits: Vec<Credit>,
    }
    #[derive(Deserialize)]
    struct Credit {
        id: String,
        /// Others are claimed, or about to be.
        status: String,
        expires_at: Option<Timestamp>,
    }
    let answer = Answer::deserialize(answer).context("invalid ChatGPT resets")?;
    let credits = answer.credits.into_iter();
    let offers = credits.filter(|credit| credit.status == "available");
    let offers = offers.map(|credit| Reset {
        id: credit.id,
        certain: true,
        expires: credit.expires_at.map(|at| Expiry {
            at: at.as_millisecond().unsigned_abs(),
            day: None,
        }),
    });
    Ok(offers.collect())
}

#[test]
fn resets_not_claimed_are_offered() {
    let credit = |id, status, expires| {
        serde_json::json!({"id":id, "reset_type":"codex_rate_limits", "status":status,
            "granted_at":"2026-06-17T00:00:00Z", "expires_at":expires})
    };
    let credits = [
        credit("a", "available", Some("2026-07-17T00:00:00Z")),
        credit("b", "redeemed", Some("2026-07-17T00:00:00Z")),
        credit("c", "available", None),
    ];
    let told = resets(Ok(
        serde_json::json!({"credits":credits, "available_count":2}),
    ));
    let reset = |id: &str, expires| Reset {
        id: id.into(),
        certain: true,
        expires,
    };
    let expiry = Expiry {
        at: 1_784_246_400_000,
        day: None,
    };
    let offers = [reset("a", Some(expiry)), reset("c", None)];
    assert_eq!((told.offers.as_slice(), told.failure), (&offers[..], None));
    assert!(resets(Ok(Value::Null)).failure.is_some());
}

#[test]
fn only_efforts_that_models_run_at_are_offered() {
    let levels = serde_json::json!([{"effort":"low"}, {"effort":"max"}, {"effort":"ultra"}]);
    let model = serde_json::json!({"slug":"gpt", "display_name":"GPT", "visibility":"list",
        "supported_reasoning_levels":levels, "default_reasoning_level":"low"});
    let models = models(serde_json::json!({"models":[model]})).unwrap();
    assert_eq!(models[0].efforts, ["low", "max"]);
}
