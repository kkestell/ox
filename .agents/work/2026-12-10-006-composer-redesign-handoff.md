# Composer redesign: orchestration handoff

You take over orchestrating the composer redesign in this checkout (branch `composer-redesign`, base `922411ce`). Read this file, the plan `.agents/plans/2026-12-10-006-composer-redesign.md`, the work log `.agents/work/2026-12-10-006-composer-redesign.md`, and the polish notes `.agents/work/2026-12-10-006-composer-redesign-polish.md`.

## State

- Committed, one commit per task: plan `9458ca43`, tasks 1–6 (`1501b290`, `1367d4eb`, `5e5a36ff`, `3728fb08`, `38902a68`, `54773fde`).
- Committed as the last commit, but not finished: a from-scratch rewrite of the composer's CSS ("Restyle" section of the work log). Lint, 284 Vitest, and 204 Playwright tests pass on it. Captures are in `/Users/kyle/.local/share/ox/worktrees/Ynbav6h2cXE/.state/composer-restyle/`; earlier tasks' captures sit beside it in `.state/composer-task1/` to `composer-task6/`.
- Remaining: fix the restyle (below), then tasks 7 (commands and skills), 8 (images), and 9 (docs, screenshots, iOS Simulator pass, delete the brief), then the polish notes, then the pull request.

## The design rule

The wireframes in `.agents/briefs/composer-redesign/` are low-fidelity. They decide what sits where and what it does: layout, structure, and behavior. They never decide colours, borders, radii, sizes, type, or spacing. Those come from the app's design language: `tokens.css` (existing scales only, no component-named tokens, nearest step), `base.css`, and the shared components. A surface looks like the app's existing surface of that kind. A border only where the app already uses one for the same kind of element. Alignment and padding are checked first: shared left edges, equal padding on opposite sides.

## The restyle needs fixing before commit

- The restyle dropped a structural element: the queue's card, which sits tucked behind the top of the box (D1, P10). That is layout, and it stays. Restore the tucked card, styled in the app's language, with the rows inside it. Check the other drawn structures the restyle may have flattened in the same way.
- Three questions for the user, open: keep the restyle's change to the transcript inset (it aligns transcript text with the box's text, app-wide), give the phone permission reply a visible field (it is now placeholder text only), and use tabular digits for queued row numbers. Ask with AskUserQuestion before fixing.

## Screenshots are the check

The user's verdict on the restyle: much better, but still no attention to detail, with many alignment and padding errors left. Sessions have been taking screenshots and not looking at them. Every work, fix, and review session, and you, open each screenshot it takes and inspect it at full size for alignment and padding before reporting. That means every edge that should line up, every pair of opposite paddings, every control's inset against its neighbours', and text baselines within a row. Each session lists each defect it found, with pixel positions, and fixes it, or reports it as a finding. "Inspected all screenshots" without the list counts as not done. Start by doing this yourself on the staged restyle's captures in `.state/composer-restyle/`, and fix what you find along with the tucked card.

## How the work runs

- Each step is its own child session with `create_session`, in this checkout. Work, review, and complex fixes: harness `pi`, model `openai/gpt-6.2-astra`, effort `high`. Small fixes whose cause is known: `openai/gpt-6.2-sol`, `high`. Claude models are out: the Claude allowance is nearly spent.
- Work sessions run the installed `/ox-work` on one task of the plan. Review sessions run `/ox-review` with "Do not fix anything; stage only the review file." Fix sessions get the review's findings. Give every session an exact scope (files it may edit, no other sessions, no commits) and require: `npm run lint`, `npx vitest run`, and the full `npx playwright test` in `cmd/ox/web`, each once, without `--retries`, with no other build or dev server running; the phone layout checked in Safari in the `Ox` iOS Simulator (UDID EFABDE2B-BFF9-47C8-9B5F-99B8AFC9C227); screenshots in dark and light into `.state/composer-taskN/`.
- A test that fails and passes on its one rerun is flaky: its cause is found and fixed, never retried away.
- Before each commit, run the full suite yourself, look at the screenshots against both the wireframe's layout and the app's existing surfaces, and read the diff. Then commit everything staged as one commit: a plain subject and a two-sentence body, no attribution.
- A product decision the plan does not settle goes to the user with AskUserQuestion. Approvals the user has given: plan items 1–8 in "Check your assumptions".
- Archive each finished child session before starting the next.

## Reporting

Report to the user after each commit in a few lines: what landed, what failed or got worse, and anything they must decide. Show dark-mode screenshots.
