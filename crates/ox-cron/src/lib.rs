//! Reads cron schedules and says when they next come.

use std::ops::RangeInclusive;

use jiff::civil::{Date, date};
use jiff::tz::TimeZone;
use jiff::{Timestamp, ToSpan};
use serde::{Deserialize, Serialize};

/// The minutes at which something happens, as the five fields of cron give them: minute, hour, day
/// of the month, month and day of the week.
///
/// A field is `*` or a list of numbers and ranges, and `*` and ranges take a step, as in
/// `*/15 9-17 * * 1-5`. Sunday is 0 or 7. A schedule that limits both kinds of day comes on either.
/// It comes at least once in 28 years.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct Schedule {
    text: String,
    minutes: Field,
    hours: Field,
    days: Field,
    months: Field,
    weekdays: Field,
}

/// The numbers a field allows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Field {
    /// Has the bit of each.
    bits: u64,
    /// Whether it starts with `*`, so it doesn't limit the days.
    any: bool,
}

impl Field {
    fn parse(text: &str, name: &str, allowed: &RangeInclusive<u32>) -> Result<Self, String> {
        let wrong = || {
            let (first, last) = (allowed.start(), allowed.end());
            format!(
                "“{text}” is no {name}: use *, or numbers from {first} to {last}, with , - and /"
            )
        };
        let number = |text: &str| {
            let number = text.parse().ok();
            number.filter(|number| allowed.contains(number))
        };
        let mut bits = 0;
        for part in text.split(',') {
            let (range, step) = match part.split_once('/') {
                Some((range, step)) => (range, step.parse().ok().filter(|&step| step > 0)),
                None => (part, Some(1)),
            };
            let range = match range.split_once('-') {
                _ if range == "*" => Some(allowed.clone()),
                Some((first, last)) => number(first).zip(number(last)).map(|(a, b)| a..=b),
                // A step needs something to step through.
                None if step != Some(1) => None,
                None => number(range).map(|number| number..=number),
            };
            let range = range.filter(|range| !range.is_empty()).ok_or_else(wrong)?;
            for number in range.step_by(step.ok_or_else(wrong)?) {
                bits |= 1 << number;
            }
        }
        Ok(Self {
            bits,
            any: text.starts_with('*'),
        })
    }

    fn has(self, number: i8) -> bool {
        self.bits & (1 << number) != 0
    }
}

impl Schedule {
    /// The schedule as it was written, with single spaces between its fields.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.text
    }

    fn comes_on(&self, date: Date) -> bool {
        let day = self.days.has(date.day());
        let weekday = self.weekdays.has(date.weekday().to_sunday_zero_offset());
        self.months.has(date.month())
            && if self.days.any || self.weekdays.any {
                day && weekday
            } else {
                day || weekday
            }
    }

    /// The start of the first minute after `after` at which it comes in `zone`. One that the clocks
    /// skip as they go forward doesn't come, and one that they repeat comes twice.
    ///
    /// # Panics
    /// If that is past the year 9999.
    #[must_use]
    pub fn next(&self, after: Timestamp, zone: &TimeZone) -> Timestamp {
        const LATER: &str = "a schedule comes again within 28 years";
        let minute = after.as_second().div_euclid(60) + 1;
        let mut time = Timestamp::from_second(minute * 60).expect(LATER);
        loop {
            let local = time.to_zoned_datetime(zone.clone());
            time = if !self.comes_on(local.date()) {
                let tomorrow = local.tomorrow().and_then(|day| day.start_of_day());
                tomorrow.expect(LATER).timestamp()
            } else if self.hours.has(local.hour()) && self.minutes.has(local.minute()) {
                return time;
            } else {
                time.checked_add(1.minute()).expect(LATER)
            };
        }
    }
}

impl TryFrom<String> for Schedule {
    type Error = String;

    fn try_from(text: String) -> Result<Self, Self::Error> {
        let fields: Vec<_> = text.split_whitespace().collect();
        let [minutes, hours, days, months, weekdays] = *fields else {
            return Err(format!(
                "“{text}” is no schedule: give five fields, for the minute, hour, day of the \
                 month, month and day of the week"
            ));
        };
        let mut weekdays = Field::parse(weekdays, "day of the week", &(0..=7))?;
        // Sunday, by its other number.
        weekdays.bits |= weekdays.bits >> 7;
        let schedule = Self {
            minutes: Field::parse(minutes, "minute", &(0..=59))?,
            hours: Field::parse(hours, "hour", &(0..=23))?,
            days: Field::parse(days, "day of the month", &(1..=31))?,
            months: Field::parse(months, "month", &(1..=12))?,
            weekdays,
            text: fields.join(" "),
        };
        // After 28 years, each date falls on the same days of the week again.
        let dates = date(2000, 1, 1).series(1.day());
        let mut dates = dates.take_while(|date| date.year() < 2028);
        if !dates.any(|date| schedule.comes_on(date)) {
            return Err(format!("“{text}” never comes"));
        }
        Ok(schedule)
    }
}

impl From<Schedule> for String {
    fn from(schedule: Schedule) -> Self {
        schedule.text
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
            local.strftime("%a %Y-%m-%d %H:%M").to_string()
        });
        times.collect()
    }

    #[test]
    fn it_comes_at_the_minutes_its_fields_allow() {
        let next = |text, after| comes(text, after, 1).remove(0);
        // 2026-12-28 is a Monday.
        assert_eq!(
            comes("* * * * *", "2026-12-28T09:59:30", 2),
            ["Mon 2026-12-28 10:00", "Mon 2026-12-28 10:01"]
        );
        // The minute it is asked in has come.
        assert_eq!(
            next("0 10 * * *", "2026-12-28T10:00:00"),
            "Tue 2026-12-29 10:00"
        );
        assert_eq!(
            comes("*/20 9-10 * * *", "2026-12-28T09:30:00", 4),
            [
                "Mon 2026-12-28 09:40",
                "Mon 2026-12-28 10:00",
                "Mon 2026-12-28 10:20",
                "Mon 2026-12-28 10:40"
            ]
        );
        assert_eq!(
            next("5,10-30/10 * * * *", "2026-12-28T09:10:00"),
            "Mon 2026-12-28 09:20"
        );
        assert_eq!(
            next("0 9 * * 1-5", "2027-01-01T12:00:00"),
            "Mon 2027-01-04 09:00"
        );
        assert_eq!(
            next("0 9 * * 7", "2026-12-28T12:00:00"),
            "Sun 2027-01-03 09:00"
        );
        assert_eq!(
            next("0 0 29 2 *", "2026-12-28T12:00:00"),
            "Tue 2028-02-29 00:00"
        );
        // Either kind of day, if it limits both.
        assert_eq!(
            comes("0 9 1 * 3", "2026-12-28T12:00:00", 2),
            ["Wed 2026-12-30 09:00", "Fri 2027-01-01 09:00"]
        );
    }

    #[test]
    fn it_follows_the_clocks_as_they_change() {
        assert_eq!(
            comes("30 2 * * *", "2027-03-13T12:00:00", 1),
            ["Mon 2027-03-15 02:30"]
        );
        assert_eq!(
            comes("0 9 * * *", "2027-03-13T08:00:00", 2),
            ["Sat 2027-03-13 09:00", "Sun 2027-03-14 09:00"]
        );
    }

    #[test]
    fn what_is_no_schedule_is_refused() {
        assert_eq!(schedule(" */5  * * * * ").unwrap().as_str(), "*/5 * * * *");
        for refused in [
            "",
            "* * * *",
            "* * * * * *",
            "60 * * * *",
            "* 24 * * *",
            "* * 0 * *",
            "* * * 13 *",
            "* * * * 8",
            "5-1 * * * *",
            "*/0 * * * *",
            "5/10 * * * *",
            "1,,2 * * * *",
            "-1 * * * *",
            "@daily",
            // February has no 30th.
            "0 0 30 2 *",
        ] {
            schedule(refused).unwrap_err();
        }
    }
}
