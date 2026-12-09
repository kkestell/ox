# Milestone 4 closing visual fixes

Scope: `.state/compare/4-composer.md-findings.md`. The desktop transcript and live composer stay full-width (F1); the draft's centered column is unchanged. The milestone's build decisions record that choice and the approved visual scope.

| Findings | Result |
| --- | --- |
| F2–F6 | Shared raised composer surface, shadow and platform-specific fills and borders. |
| F7–F10 | Lucide harness mark, emphasized model, secondary effort, pending spinner without an idle chevron. Send and solid Stop have smaller visible discs inside unchanged button targets; disabled Send dims the accent. The blank editor keeps its accessible name but has no placeholder. |
| F11–F15 | Separate usage windows with a dot, mute remaining time, soften desktop table rules. Keep GitHub Primer grammar colors (F13). Composer errors use a compact filled warning and dedicated red. Draft rows use the plain document at the shared trailing-mark size. |
| F16–F23 | Shared approval and option fills; distinct raised controls on desktop; outlined neutral phone pills for permission and question actions. Other is secondary. Native radio/checkbox inputs retain label-sized hit areas, keyboard focus and accessible descriptions behind Lucide checkmarks. Desktop Next retains its accent when disabled; disabled neutral actions dim. |
| F24–F27 | The shared settings menu gets a translucent, blurred surface and soft shadow in the composer, with rounded phone corners. Commands have an accent selection, bold monospace names, regular supporting type sized for each platform, and no editor divider. |

Departures from the screenshots: Lucide Asterisk and Pi identify the harness rather than copying brand artwork; other harnesses get a terminal mark. Semantic colors and sizes share the design scale rather than matching individual glyph pixels. Phone controls retain touch targets; settings retain their current values, and commands retain the current catalog and six-row behavior. No fixture branches or syntax overrides.

Checks and captures under `.state/visual-fix/`:

- `make lint-web` (Biome and TypeScript), `make format-docs`, `git diff --cached --check`.
- `npx vitest run src/{settings,commands,usage,approval,composer}.test.ts`: 39 passed. Focused Playwright interactions from `approvals`, `composer`, `controls` and `drafts`: 18 passed on desktop Chromium and phone WebKit, no retries. `browser.log` lists the exact cases. Inspected `desktop-check.png`, `phone-check.png` and their source captures under `playwright/`.
- Built the client and relay, served `.state/integration/ios/scene.json` with `scripts/screenshots.py serve`, and opened the question and permission sessions in dark Safari on the booted iOS 27.2 Simulator. Tapped Other and entered an answer with the software keyboard; the checked choice, editable answer, enabled Next, settings and Stop remained visible without zoom. Inspected the settled permission panel, neutral action pills and smaller Stop. Captures: `ios-question.png`, `ios-other.png`, `ios-keyboard.png`, `ios-permission-settled.png`.

No reference recheck. The milestone orchestrator runs the integrated suite; the user judges the revised client.
