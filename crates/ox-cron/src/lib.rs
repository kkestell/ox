//! Reads cron schedules and says when they next come.

use croner::Cron;
use croner::parser::{CronParser, Seconds, Year};
use jiff::Timestamp;
use jiff::tz::TimeZone;
use serde::{Deserialize, Serialize};

/// The minutes at which something happens, as the five fields of cron give them: minute, hour, day
/// of the month, month and day of the week.
///
/// It comes at least once.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct Schedule(
    /// Boxed, as it is large.
    Box<Cron>,
);

impl Schedule {
    /// The schedule as it was written.
    #[must_use]
    pub fn as_str(&self) -> &str {
        self.0.as_str()
    }

    /// The start of the first minute after `after` at which it comes in `zone`.
    ///
    /// # Panics
    /// If that is past the year 5000.
    #[must_use]
    pub fn next(&self, after: Timestamp, zone: &TimeZone) -> Timestamp {
        let after = after.to_zoned_datetime(zone.clone());
        let next = self.0.find_next_occurrence(&after, false);
        next.expect("a schedule comes again").timestamp()
    }
}

impl TryFrom<String> for Schedule {
    type Error = String;

    fn try_from(text: String) -> Result<Self, Self::Error> {
        let parser = CronParser::builder()
            .seconds(Seconds::Disallowed)
            .year(Year::Disallowed)
            .build();
        let schedule = parser.parse(&text);
        let schedule = schedule.map_err(|error| format!("“{text}” is no schedule: {error}"))?;
        let epoch = Timestamp::UNIX_EPOCH.to_zoned_datetime(TimeZone::UTC);
        if schedule.find_next_occurrence(&epoch, false).is_err() {
            return Err(format!("“{text}” never comes"));
        }
        Ok(Self(schedule.into()))
    }
}

impl From<Schedule> for String {
    fn from(schedule: Schedule) -> Self {
        schedule.as_str().into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn schedule(text: &str) -> Result<Schedule, String> {
        Schedule::try_from(text.to_owned())
    }

    /// When `text` comes after `after`, `count` times over, in Chicago.
    fn comes(text: &str, after: &str, count: usize) -> Vec<String> {
        let zone = TimeZone::get("America/Chicago").unwrap();
        let after = after.parse::<jiff::civil::DateTime>().unwrap();
        let mut time = after.to_zoned_datetime(zone.clone()).unwrap().timestamp();
        let schedule = schedule(text).unwrap();
        let times = (0..count).map(|_| {
            time = schedule.next(time, &zone);
            let local = time.to_zoned_datetime(zone.clone());
            local.strftime("%a %Y-%m-%d %H:%M:%S%.f").to_string()
        });
        times.collect()
    }

    #[test]
    fn it_comes_at_the_start_of_each_minute_its_fields_allow() {
        // 2026-12-28 is a Monday.
        assert_eq!(
            comes("* * * * *", "2026-12-28T09:59:30.5", 2),
            ["Mon 2026-12-28 10:00:00", "Mon 2026-12-28 10:01:00"]
        );
        // The minute it is asked in has come.
        assert_eq!(
            comes("0 10 * * *", "2026-12-28T10:00:00.5", 1),
            ["Tue 2026-12-29 10:00:00"]
        );
        // Either kind of day, if it limits both.
        assert_eq!(
            comes("0 9 1 * WED", "2026-12-28T12:00:00", 2),
            ["Wed 2026-12-30 09:00:00", "Fri 2027-01-01 09:00:00"]
        );
    }

    #[test]
    fn it_misses_no_day_as_the_clocks_change() {
        // They skip from 2:00 to 3:00.
        assert_eq!(
            comes("30 2 * * *", "2027-03-13T12:00:00", 2),
            ["Sun 2027-03-14 03:00:00", "Mon 2027-03-15 02:30:00"]
        );
        // They repeat from 1:00 to 2:00.
        assert_eq!(
            comes("30 1 * * *", "2027-11-06T12:00:00", 2),
            ["Sun 2027-11-07 01:30:00", "Mon 2027-11-08 01:30:00"]
        );
    }

    #[test]
    fn what_is_no_schedule_is_refused() {
        assert_eq!(schedule("*/5 * * * *").unwrap().as_str(), "*/5 * * * *");
        for refused in [
            "",
            "* * * *",
            // With seconds, or a year.
            "* * * * * *",
            "* * * * * * *",
            "60 * * * *",
            // February has no 30th.
            "0 0 30 2 *",
        ] {
            schedule(refused).unwrap_err();
        }
    }
}
