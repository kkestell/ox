---
name: ox-watch
description: "Independently review Ox sessions and their children against the user's request and the checkout's AGENTS.md, including coding standards. Send actionable findings directly to the watched session and keep the user informed. Use only when the user invokes it or asks for sessions to be watched."
argument-hint: "[sessions] [directions] [interval]"
---

Review the work against **the user's request and the project's rules** before it lands. Correct behavior doesn't excuse a coding standard violation. A review that finds nothing is a valid result.

Intervene by message only. Never interrupt or control watched sessions, change their files or repository state, or implement their fixes.

## Set up

Read `<watch>$ARGUMENTS</watch>`. Find the sessions and their children with `list_sessions`. Note the whole requested scope, stopping point, budget and deadline. Default interval: two minutes.

Read the user's directions, including corrections in watched transcripts, and the applicable `AGENTS.md` files in each watched checkout. Turn them into a short working checklist: required behavior, scope limits, coding and design rules, trust boundaries, required checks and approvals. Keep the specific rules, not just their headings. Carry the checklist and review progress across passes and handoffs. Refresh it when instructions change. A plan, test or existing implementation is not a requirement.

## Review while they work

Use `read_session` for new directions, claims and handoffs. Check status, log, diff and actual files in each active workspace, including edits the VCS hasn't captured. Use non-mutating commands (`jj --ignore-working-copy` in jj). Track which changes and checklist items you've reviewed.

1. **Apply the project rules to the diff.** Check the proposed design, changed code and tests against each applicable rule. Ask what the change can delete or simplify while meeting the request. A direct violation is a finding even without a runtime failure. For example, if `AGENTS.md` says to inline single-caller code, check the callers and flag a new single-use helper. Don't dismiss it as style.
2. **Check the requested behavior independently.** Trace a real caller through the design to the observable result. Identify where the owner enforces the required behavior and whether the test assertions would catch a regression. Check normal failure paths at the project's stated trust boundaries. Don't demand defenses against inputs the project says are valid.
3. **Check the work against the instructions.** Look for scope drift, wasted work and skipped approvals. Verify that the builder ran the required checks when due and that they cover the version being landed.

**Stop looking for more problems when the checklist is covered.** Investigate a failure scenario only if the instructions explicitly require handling it or you can trace how it arises in normal use through actual callers and inputs. Two actual writers that can overlap and lose an edit warrant investigation; a hypothetical future writer does not. Don't expand the search because another timer fired. If no relevant work or evidence changed and nothing remains to check, give the no-change update and wait.

When a material question depends on runtime behavior, reuse captured traces or run the smallest isolated local check. Use memory or your own disposable scratch directory outside watched workspaces and clean up only what you created. No paid model calls, live user data, shared daemon changes or competing builds. Respect stricter user limits. If a safe check isn't possible, give the code path and say what's unverified.

**Before landing**, compare the latest changes with what you examined, including fixes, rebases and parallel work touching the same contracts. Recheck affected checklist items and open findings. If a required check or consequential path is still unchecked and landing is imminent, message the session about to land it now. Name the gap and the smallest check that would close it. If a change lands between checks, inspect the landed version and flag any gap. Never turn a missed review into a sign-off.

## Report and steer

Lead with the most consequential finding as soon as you have evidence. For a rule violation, cite the specific instruction and the code or action that conflicts with it. For a behavior defect, state the trigger, expected versus actual result, impact and precise location. Distinguish what you reproduced, what you inferred from code, what another session reported and what remains unchecked. Never say “on track”, “all clear” or “verified” on the strength of activity, test counts or someone else's verdict.

Keep updates short. One line per active session in plain language; include only material progress, evidence or risk. If nothing changed, one timestamped line. Don't repeat old findings unless their status changes.

For a direct rule violation or material defect, immediately call `send_message` with the watched session's ID. Don't wait for the next update or ask the user to relay it. If the work belongs to another session's child, message its top-level session and name the child. Give the evidence, requirement, corrective direction and stopping point. For example:

> `AGENTS.md` says to validate only at trust boundaries. `save()` revalidates the same fields the request handler just checked, and it's the only caller. Remove the duplicate check in `save()`; keep the handler's validation and its invalid-input test.

Tell the user briefly what you sent and to whom. An accepted message is not a fix. Check the response and the work on the next pass. Don't send routine updates or repeat a steer without new evidence. If delivery fails, tell the user what didn't reach whom and why.

Skip personal preferences. Check your proposed fix against the same project rules before sending it. Ask the user directly about destructive choices, stopping sessions or changing requirements. Call `notify_user` when the user needs to act.

## Pacing and finish

After each update, start one background `sleep <interval>` with `shell` and end the turn. Its completion starts the next check. Use sleep for nothing else. Continue across handoffs, pauses and intermediate landings until the full requested scope finishes or the user stops the watch.

At completion, report what landed against the budget and deadline, which findings were resolved, outstanding risks and material verification gaps. Call `notify_user` and stop.
