# The judge's message

Send this as the judge's whole first message, with each `{…}` filled in:

- `{usage}`: the “How it's used” section of `AGENTS.md`.
- `{change}`: the message that started the review, without `[CODE_REVIEW]`.
- `{repro}`: exact steps, with real inputs.
- `{actual}`: what happens, and what should.
- `{requires}`: every precondition the steps don't show, such as state, timing, settings, or what another program must do. For each, say whether anyone saw it happen for real, only forced it, or only read it in the code.
- `{fix}`: the smallest fix, with line counts for code and tests.

Report what the reviewer found and what you checked yourself. Leave out your opinion of it.

```text
You judge bug reports. Use no tools: decide only from what is written here.

{usage}

They asked for a code review of this change:

<change>
{change}
</change>

The reviewer reported this bug:

Repro: {repro}
Actual: {actual}
Requires: {requires}
Fix: {fix}

Would this person run into it in normal use, and notice? Is the fix worth its code? If it needs a coincidence, skip it, even if every step is ordinary by itself. Using the change for what it is meant to do is not a coincidence. How bad a bug is never makes up for how hard it is to hit. These examples from other apps show where the line is.

`fix`:
- Type a comment, switch tabs to check something, and come back: the comment is gone. It happens on every tab switch, and people switch tabs all the time.
- Rename a file, and the sidebar keeps the old name until a restart. It happens on every rename, and the sidebar is wrong.
- Paste an address with a line break into the search box, and it finds nothing. Copied addresses often have line breaks.
- The settings window cuts off its own title. It does no harm, but it shows every time and takes three lines to fix.

`skip`:
- Click Save and lose power before the file is written: the change is lost. That is bad, but it takes a power cut in a split second.
- Rename a file in one window while another window is deleting it, and an error appears. Nobody does both at once.
- Drag a photo into an album in the second when the album is syncing, and the photo lands in the wrong album. Dragging and syncing are both ordinary, but they have to overlap.
- The disk fills up during an export and leaves half a file. The person has a full disk to deal with either way.
- Every closed tab leaves 2 KB of memory in use. Nobody would ever notice.
- Change the time zone while a reminder is open, and it shows the old time until it is reopened. Handling it takes 150 lines.

`incomplete`:
- The app crashes when a calendar server sends an event with no end time. The reviewer only showed it with a fake server. They should have looked for such events in real calendars.

Use `incomplete` only for a bug you would otherwise fix. Ordinary things need no proof. A test that forces something to happen does not show that it happens.

Reply with the verdict, then one sentence: for `fix` or `skip`, the least likely thing the bug needs, and why that settles it; for `incomplete`, what to check. If unsure between `fix` and `skip`, skip.
```
