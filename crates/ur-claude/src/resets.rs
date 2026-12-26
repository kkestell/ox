//! The resets of Claude's limits that the user has to claim. Claude Code doesn't tell of them, so
//! this reads two independent public trackers of Anthropic's announcements.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, ensure};
use jiff::civil::Date;
use jiff::tz::TimeZone;
use jiff::{SignedDuration, Timestamp, ToSpan};
use serde::Deserialize;
use ur_harness::{Expiry, Reset, Resets};
use ureq::Agent;
use ureq::tls::TlsConfig;

/// Where the user sees and claims the resets of their account.
const PAGE: &str = "https://claude.ai/settings/usage";

/// How long one tracker can take to answer.
const PATIENCE: Duration = Duration::from_secs(20);

/// How long a check holds.
const REFRESH: Duration = Duration::from_hours(1);

/// How long a tracker can fail before the user hears of it.
const GRACE: Duration = Duration::from_hours(3);

/// How long an offer without a known deadline shows, in days. Most have lasted a month.
const UNDATED: i64 = 30;

/// The trackers, for every session: what they say depends on none.
static TRACKERS: Mutex<Trackers> = Mutex::new(Trackers {
    begun: None,
    all: [
        // Its API leaves out resets to claim, but the file it is made from has them.
        Tracker::new(
            "Claude Resets",
            "https://raw.githubusercontent.com/silnt-awaken/claude-resets/main/content/resets.json",
            claude_resets,
        ),
        Tracker::new(
            "LimitSlate",
            "https://limitslate.com/official-updates.json",
            limitslate,
        ),
    ],
});

struct Trackers {
    /// When the last check began.
    begun: Option<Instant>,
    all: [Tracker; 2],
}

struct Tracker {
    name: &'static str,
    url: &'static str,
    read: fn(&str, Timestamp) -> Result<Vec<Offer>>,
    /// What it last said.
    offers: Vec<Offer>,
    /// When it last did.
    answered: Option<Instant>,
    /// Why it hasn't since.
    failure: Option<String>,
}

/// A reset to claim, as one tracker has it.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Offer {
    announced: Date,
    expires: Option<Deadline>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Deadline {
    /// The date as Anthropic gives it, in California.
    day: Date,
    /// The end of that date, unless the tracker has the time.
    at: Timestamp,
    /// Whether it has.
    timed: bool,
}

impl Deadline {
    fn on(day: Date) -> Result<Self> {
        let end = day.at(23, 59, 0, 0).to_zoned_datetime(california()?)?;
        Ok(Self {
            day,
            at: end.timestamp(),
            timed: false,
        })
    }

    fn at(at: Timestamp) -> Result<Self> {
        Ok(Self {
            day: at.to_zoned_datetime(california()?).date(),
            at,
            timed: true,
        })
    }
}

fn california() -> Result<TimeZone> {
    Ok(TimeZone::get("America/Los_Angeles")?)
}

impl Tracker {
    const fn new(
        name: &'static str,
        url: &'static str,
        read: fn(&str, Timestamp) -> Result<Vec<Offer>>,
    ) -> Self {
        Self {
            name,
            url,
            read,
            offers: Vec::new(),
            answered: None,
            failure: None,
        }
    }

    fn take(&mut self, answer: Result<Vec<Offer>>) {
        match answer {
            Ok(offers) => {
                self.offers = offers;
                self.answered = Some(Instant::now());
                self.failure = None;
            }
            Err(error) => self.failure = Some(format!("{}: {error:#}", self.name)),
        }
    }

    /// Why it has said nothing for longer than `grace`, if so.
    fn silent(&self, grace: Duration) -> Option<&str> {
        let recent = self.answered.is_some_and(|at| at.elapsed() < grace);
        self.failure.as_deref().filter(|_| !recent)
    }
}

/// Ask the trackers again, on threads of their own, unless they were asked within the hour.
pub fn check() {
    let mut trackers = TRACKERS.lock().unwrap();
    if trackers
        .begun
        .is_some_and(|begun| begun.elapsed() < REFRESH)
    {
        return;
    }
    trackers.begun = Some(Instant::now());
    let client = client();
    for (index, tracker) in trackers.all.iter().enumerate() {
        let (client, url, read) = (client.clone(), tracker.url, tracker.read);
        thread::spawn(move || {
            let answer = get(&client, url).and_then(|text| read(&text, Timestamp::now()));
            TRACKERS.lock().unwrap().all[index].take(answer);
        });
    }
}

/// What the trackers have said, or nothing until one has answered or failed.
pub fn known() -> Option<Resets> {
    let trackers = TRACKERS.lock().unwrap();
    let all = &trackers.all;
    if all
        .iter()
        .all(|t| t.answered.is_none() && t.failure.is_none())
    {
        return None;
    }
    Some(summary(all, GRACE, Timestamp::now()))
}

fn summary(trackers: &[Tracker], grace: Duration, now: Timestamp) -> Resets {
    let offers = trackers.iter().flat_map(|tracker| &tracker.offers);
    let failures: Vec<_> = (trackers.iter())
        .filter_map(|tracker| tracker.silent(grace))
        .collect();
    Resets {
        subscription: "Claude".into(),
        page: PAGE.into(),
        offers: open(offers, now),
        failure: (!failures.is_empty()).then(|| failures.join("; ")),
    }
}

/// The resets among `offers` still to claim. The trackers share no ID, so offers announced on one
/// day that expire on one day are the same.
fn open<'a>(offers: impl Iterator<Item = &'a Offer>, now: Timestamp) -> Vec<Reset> {
    let mut announced: BTreeMap<Date, BTreeMap<Date, &Deadline>> = BTreeMap::new();
    for offer in offers {
        let deadlines = announced.entry(offer.announced).or_default();
        if let Some(deadline) = &offer.expires {
            let known = deadlines.entry(deadline.day).or_insert(deadline);
            if (deadline.timed, known.at) > (known.timed, deadline.at) {
                *known = deadline;
            }
        }
    }
    let today = now.to_zoned_datetime(TimeZone::UTC).date();
    let mut resets = Vec::new();
    for (day, deadlines) in announced {
        // A tracker without the deadline tells of the same offers as one with it.
        if deadlines.is_empty() && today <= day.saturating_add(UNDATED.days()) {
            resets.push(Reset {
                id: day.to_string(),
                certain: false,
                expires: None,
            });
        }
        let left = deadlines.values().filter(|deadline| deadline.at > now);
        resets.extend(left.map(|deadline| Reset {
            id: format!("{day}/{}", deadline.day),
            certain: false,
            expires: Some(Expiry {
                at: deadline.at.as_millisecond().unsigned_abs(),
                day: (!deadline.timed).then(|| deadline.day.to_string()),
            }),
        }));
    }
    resets
}

fn client() -> Agent {
    let tls = TlsConfig::builder()
        .unversioned_rustls_crypto_provider(Arc::new(rustls_graviola::default_provider()));
    let config = Agent::config_builder()
        .tls_config(tls.build())
        .timeout_global(Some(PATIENCE))
        .user_agent(concat!("ur/", env!("CARGO_PKG_VERSION")));
    config.build().into()
}

fn get(client: &Agent, url: &str) -> Result<String> {
    Ok(client.get(url).call()?.body_mut().read_to_string()?)
}

fn claude_resets(text: &str, _now: Timestamp) -> Result<Vec<Offer>> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Entry {
        editorial_status: String,
        event_status: String,
        time: Time,
        /// Only a reset to claim has one.
        reset_offer: Option<Expiry>,
    }
    /// One or the other.
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Time {
        announced_at: Option<Timestamp>,
        announced_on: Option<Date>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Expiry {
        expires_on: Date,
        expires_at: Option<Timestamp>,
    }
    let entries: Vec<Entry> = serde_json::from_str(text).context("invalid list")?;
    let held = |entry: &Entry| {
        entry.editorial_status == "published"
            && !["cancelled", "retracted"].contains(&&*entry.event_status)
    };
    let offers = entries.into_iter().filter(held).filter_map(|entry| {
        let Expiry {
            expires_on,
            expires_at,
        } = entry.reset_offer?;
        let Time {
            announced_at,
            announced_on,
        } = entry.time;
        let day =
            announced_on.or_else(|| Some(announced_at?.to_zoned_datetime(TimeZone::UTC).date()));
        Some(
            day.context("an offer without a date")
                .and_then(|announced| {
                    let expires = expires_at.map_or_else(|| Deadline::on(expires_on), Deadline::at);
                    let expires = Some(expires?);
                    Ok(Offer { announced, expires })
                }),
        )
    });
    offers.collect()
}

fn limitslate(text: &str, now: Timestamp) -> Result<Vec<Offer>> {
    #[derive(Deserialize)]
    struct Answer {
        /// Each half hour, unless the tracker has stopped.
        checked_at: Timestamp,
        events: Vec<Event>,
    }
    #[derive(Deserialize)]
    struct Event {
        date: Timestamp,
        provider: String,
        r#type: String,
        /// Of a reset of every limit.
        offer: Option<Expiry>,
        /// Of a reset for one model.
        expires_at: Option<Date>,
    }
    #[derive(Deserialize)]
    struct Expiry {
        expires_at: Option<Timestamp>,
    }
    let answer: Answer = serde_json::from_str(text).context("invalid list")?;
    ensure!(
        now.duration_since(answer.checked_at) < SignedDuration::from_hours(48),
        "not updated since {}",
        answer.checked_at
    );
    let claimed = ["banked_reset", "model_reset_grant"];
    let offers = (answer.events.into_iter())
        .filter(|event| event.provider == "claude" && claimed.contains(&&*event.r#type))
        .map(|event| {
            let exact = event.offer.and_then(|offer| offer.expires_at);
            Ok(Offer {
                announced: event.date.to_zoned_datetime(TimeZone::UTC).date(),
                expires: match (exact, event.expires_at) {
                    (Some(at), _) => Some(Deadline::at(at)?),
                    (None, Some(day)) => Some(Deadline::on(day)?),
                    (None, None) => None,
                },
            })
        });
    offers.collect()
}

#[cfg(test)]
mod tests {
    use anyhow::anyhow;
    use serde_json::{Value, json};

    use super::*;

    fn at(time: &str) -> Timestamp {
        time.parse().unwrap()
    }

    fn millis(time: &str) -> u64 {
        at(time).as_millisecond().unsigned_abs()
    }

    /// The offer of December 21, 2026 as each tracker had it, with entries that are no offers.
    fn holiday() -> [Vec<Offer>; 2] {
        let event = |time: Value, offer: Value, status: &str| {
            json!({"kind":"credit", "editorialStatus":"published", "eventStatus":status,
                "time":time, "resetOffer":offer})
        };
        let first = json!([
            event(
                json!({"precision":"date", "announcedOn":"2026-12-21"}),
                json!({"expiresOn":"2026-12-24", "expiresAt":"2026-12-25T07:59:00Z"}),
                "confirmed"
            ),
            event(
                json!({"precision":"exact", "announcedAt":"2026-12-20T18:35:27Z"}),
                json!({"expiresOn":"2026-12-30"}),
                "retracted"
            ),
            event(
                json!({"precision":"exact", "announcedAt":"2026-12-19T18:35:27Z"}),
                Value::Null,
                "confirmed"
            ),
        ]);
        let event = |provider: &str, kind: &str| {
            json!({"date":"2026-12-21T19:45:12.000Z", "provider":provider, "type":kind,
                "offer":{"expires_at":"2026-12-25T07:59:00.000Z"}})
        };
        let second = json!({"checked_at":"2026-12-21T22:14:00.000Z", "events":[
            event("claude", "banked_reset"),
            event("codex", "banked_reset"),
            event("claude", "global_reset"),
        ]});
        let now = at("2026-12-21T22:30:00Z");
        [
            claude_resets(&first.to_string(), now).unwrap(),
            limitslate(&second.to_string(), now).unwrap(),
        ]
    }

    #[test]
    fn either_tracker_alone_tells_of_a_reset_until_it_expires() {
        let [first, second] = holiday();
        let both = [first.clone(), second.clone()].concat();
        for offers in [first, second, both] {
            let told = open(offers.iter(), at("2026-12-25T07:58:59Z"));
            let reset = Reset {
                id: "2026-12-21/2026-12-24".into(),
                certain: false,
                expires: Some(Expiry {
                    at: millis("2026-12-25T07:59:00Z"),
                    day: None,
                }),
            };
            assert_eq!(told, [reset]);
            assert_eq!(open(offers.iter(), at("2026-12-25T07:59:00Z")), []);
        }
    }

    /// An offer of November 9, 2026.
    fn offer(expires: Option<Deadline>) -> Offer {
        Offer {
            announced: "2026-11-09".parse().unwrap(),
            expires,
        }
    }

    fn on(day: &str) -> Deadline {
        Deadline::on(day.parse().unwrap()).unwrap()
    }

    #[test]
    fn a_tracker_with_the_time_of_a_deadline_overrides_one_with_its_date() {
        let dated = offer(Some(on("2026-12-10")));
        let timed = offer(Some(Deadline::at(at("2026-12-10T22:00:00Z")).unwrap()));
        for offers in [[&dated, &timed], [&timed, &dated]] {
            let told = open(offers.into_iter(), at("2026-12-10T21:59:59Z"));
            let expiry = Expiry {
                at: millis("2026-12-10T22:00:00Z"),
                day: None,
            };
            assert_eq!(told.len(), 1);
            assert_eq!(told[0].expires, Some(expiry));
            // Nor does the date bring it back.
            assert_eq!(open(offers.into_iter(), at("2026-12-10T22:00:00Z")), []);
        }
        let expiry = Expiry {
            at: millis("2026-12-11T07:59:00Z"),
            day: Some("2026-12-10".into()),
        };
        let told = open([&dated].into_iter(), at("2026-12-10T22:00:00Z"));
        assert_eq!(told[0].expires, Some(expiry));
    }

    #[test]
    fn resets_announced_together_that_expire_apart_are_told_apart() {
        let offers = [
            offer(Some(on("2026-11-16"))),
            offer(Some(on("2027-03-08"))),
            // The same, from a tracker without the deadlines.
            offer(None),
        ];
        let ids = |now| {
            let told = open(offers.iter(), at(now)).into_iter();
            told.map(|reset| reset.id).collect::<Vec<_>>()
        };
        let long = "2026-11-09/2027-03-08";
        assert_eq!(ids("2026-11-13T00:00:00Z"), ["2026-11-09/2026-11-16", long]);
        assert_eq!(ids("2026-12-25T00:00:00Z"), [long]);
    }

    #[test]
    fn a_grant_for_one_model_has_the_deadline_the_tracker_gives() {
        let list = json!({"checked_at":"2026-11-10T00:00:00Z", "events":[
            {"date":"2026-11-09T19:04:19.000Z", "provider":"claude", "type":"model_reset_grant",
                "expires_at":"2027-03-08"},
            {"date":"2026-11-09T19:16:05.000Z", "provider":"claude", "type":"model_reset_grant",
                "expires_at":null},
        ]});
        let told = limitslate(&list.to_string(), at("2026-11-10T00:00:00Z")).unwrap();
        assert_eq!(told, [offer(Some(on("2027-03-08"))), offer(None)]);
    }

    #[test]
    fn a_reset_without_a_deadline_shows_for_a_month() {
        let announced = "2026-09-22".parse().unwrap();
        let offer = Offer {
            announced,
            expires: None,
        };
        let shows = |now| !open([&offer].into_iter(), at(now)).is_empty();
        assert!(shows("2026-10-22T12:00:00Z"));
        assert!(!shows("2026-10-23T12:00:00Z"));
    }

    #[test]
    fn a_tracker_that_stops_is_told_of_and_what_it_said_stays() {
        let stale = json!({"checked_at":"2026-12-19T00:00:00Z", "events":[]});
        let now = at("2026-12-21T22:30:00Z");
        let mut tracker = Tracker::new("LimitSlate", "", limitslate);
        tracker.take(Ok(holiday().concat()));
        tracker.take(limitslate(&stale.to_string(), now));
        let trackers = [tracker];
        let early = summary(&trackers, GRACE, now);
        assert_eq!((early.offers.len(), early.failure), (1, None));
        let late = summary(&trackers, Duration::ZERO, now);
        assert_eq!(late.offers.len(), 1);
        let failure = late.failure.unwrap();
        assert!(
            failure.starts_with("LimitSlate: not updated since"),
            "{failure}"
        );
    }

    #[test]
    fn a_tracker_that_never_answered_is_told_of_at_once() {
        let mut tracker = Tracker::new("LimitSlate", "", limitslate);
        tracker.take(Err(anyhow!("offline")));
        let told = summary(&[tracker], GRACE, at("2026-12-21T22:30:00Z"));
        assert_eq!(told.failure.as_deref(), Some("LimitSlate: offline"));
    }
}
