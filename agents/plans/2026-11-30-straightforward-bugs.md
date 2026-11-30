# Settings files, framing, Tailscale startup, zoom, and editor tabs

## Goal

Five contained fixes in one pull request:

- [#118](https://github.com/kkestell/ox/issues/118), audit
  [F1](../audits/2026-11-29-ox-X8McPQUE3o2.md#f1-a-project-settings-file-can-bill-claude-to-an-api-key-or-another-provider):
  an `env` block or `apiKeyHelper` in a Claude settings file runs Claude on an
  API key, another provider, another effort, or another model than Ox shows.
  Ox's `--settings` flag outranks every settings file but managed policy, so
  it blanks them for sessions, titling, and model discovery.
- [#258](https://github.com/kkestell/ox/issues/258), audit
  [F3](../audits/2026-11-29-ox-X8McPQUE3o2.md#f3-any-web-page-can-frame-ox-and-steer-the-users-clicks):
  every relay response refuses framing.
- #258, audit
  [F9](../audits/2026-11-29-ox-X8McPQUE3o2.md#f9-ox-serves-nothing-when-the-configured-tailscale-address-is-down):
  when the Tailscale address cannot be bound at startup, `ox` serves the local
  address alone and logs why. No retry; the Tailscale address returns on the
  next start. A local bind failure still exits.
- [#237](https://github.com/kkestell/ox/issues/237): the viewport lets the
  reader pinch-zoom; every field on a touch screen is 16px or larger, so iOS
  does not zoom on focus.
- [#236](https://github.com/kkestell/ox/issues/236): editor tabs follow the
  W3C APG tabs pattern: arrow keys, roving focus, `aria-controls`, a labelled
  tab panel, and focus kept on a tab after a close.

## Related code

- `internal/claude/claude.go` — `startProcess` passes
  `--settings={"crossSessionInbound":"refuse"}`; `overrides` and `launchEnv`
  strip the environment; `discoverModels` runs the model-list call.
- `internal/claude/ask.go` — the titling call; no `--settings` today.
- `internal/claude/claude_test.go` — `TestClaudeStartsWithOxsChoices` (env),
  `TestClaudeRunsAsAnOxSession` (reads `--settings`), `TestClaudeModelList`.
- `internal/claude/ask_test.go` — reads the titling call's arguments.
- `internal/server/live_test.go` — `TestLive` and its `section`s.
- `cmd/ox/main.go` — `main`'s listen loop (`log.Fatal` on any bind),
  `webAddrs`, `handler`, `checkHost`.
- `cmd/ox/main_test.go` — relay tests on `r.handler` with `httptest`.
- `cmd/ox/web/index.html:5` — the viewport meta.
- `cmd/ox/web/src/style.css:1011-1031` — the touch-screen block;
  `.composer .select select { font-size: inherit; }` leaves the composer's
  selects at `--text-lg` (15px), the one field under 16px.
- `cmd/ox/web/src/TabArea.tsx` — `GroupView` (`.group-body`), `Strip` (the
  `tablist`).
- `cmd/ox/web/src/FileView.tsx` — `FileView` and `ImageView` put
  `role="tabpanel"` on their inner elements, unlabelled and controlled by no
  tab.
- `cmd/ox/web/src/tabs.ts` — `activate`, `closeTab`, `withoutTab` (keeps the
  group focused when it survives, else focuses the first group).

## Decisions

- **One flag value for every Claude call.** A package-level `flagSettings`
  string in `claude.go`, marshalled once from `crossSessionInbound: "refuse"`,
  `apiKeyHelper: ""`, and `env` mapping each name in `overrides` to `""`.
  `startProcess`, `ask`, and `discoverModels` all pass
  `"--settings="+flagSettings`. `crossSessionInbound` is harmless on the
  one-shot calls, and one value keeps one rule.
- **`overrides` names every variable explicitly.** A settings `env` block
  cannot blank a prefix, so `overrides` gains the `ANTHROPIC_` names that pick
  the account, endpoint, or model: `ANTHROPIC_API_KEY`,
  `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `ANTHROPIC_UNIX_SOCKET`,
  `ANTHROPIC_MODEL`, `ANTHROPIC_DEFAULT_OPUS_MODEL`,
  `ANTHROPIC_DEFAULT_SONNET_MODEL`, `ANTHROPIC_DEFAULT_HAIKU_MODEL`,
  `ANTHROPIC_DEFAULT_FABLE_MODEL`, `ANTHROPIC_SMALL_FAST_MODEL`, beside the
  existing effort, provider, and account names. `launchEnv` keeps stripping
  the whole `ANTHROPIC_` prefix plus `overrides`; its comment and the
  `overrides` comment name both uses.
- **Settings:** with the flag, a project, local, or user settings file can no
  longer change the account, provider, model alias, or effort the process
  runs with. Managed policy settings still outrank the flag; that is the
  administrator's choice, not a defect.
- **Claude Code** (live, Haiku 5.5, Claude Code 2.1.332, clean environment,
  probe directory with `.claude/settings.json`):
  - Project `apiKeyHelper: "echo sk-ant-bogus"`: "Invalid API key · Fix
    external API key". With `--settings={"apiKeyHelper":""}`: success on the
    subscription. So `apiKeyHelper` needs the same blanking.
  - Project `env` `ANTHROPIC_API_KEY` + `CLAUDE_CODE_USE_BEDROCK=1`: AWS
    credentials error. With both blanked in `--settings` `env`: success.
  - Project `env` `CLAUDE_CODE_EFFORT_LEVEL=low` +
    `ANTHROPIC_DEFAULT_HAIKU_MODEL=claude-bogus-1`, `--model=haiku
    --effort=high`: refused for model `claude-bogus-1`. With the full blank
    flag above: success, and Bash's `CLAUDE_EFFORT` read `high`.
  - The full blank flag with no project settings: success, effort `high`. An
    empty value counts as unset.

  These go into `docs/harnesses/claude-code.md` §1 Environment.
- **Framing headers.** `handler` wraps `checkHost(mux)` in one function that
  sets `Content-Security-Policy: frame-ancestors 'none'` and
  `X-Frame-Options: DENY` before calling it, so every response carries them,
  refusals included. The page frames nothing of its own, so nothing changes
  for the user.
- **Tailscale bind.** A new `listen(addrs []string) ([]listener, error)` in
  `cmd/ox/main.go`, where `type listener struct { addr string; net.Listener }`.
  It binds `addrs[0]` and returns its error; each later address that fails is
  logged with `log.Printf` (the address, the error, and that `ox` serves the
  local address alone until it restarts) and left out. `main` prints
  `http://<addr>` for each returned listener and serves each. The relay still
  accepts the configured Tailscale host; no request can arrive on an unbound
  address. A Tailscale listener that fails after binding keeps today's
  behavior.
- **Trust boundaries:** the framing headers narrow who can drive the page to
  top-level loads. The Tailscale change opens no listener that was not open
  before.
- **Zoom.** Drop `maximum-scale=1` from the viewport. On touch screens, the
  composer's `.select` and `button.picker` move from `--text-lg` to
  `--text-xl` (16px) together, so the pickers stay one size; `.head` and
  `.usage` stay `--text-lg`. Every other field already takes `--text-2xl`
  (17px). The touch block's comment says the fields' size, not the viewport,
  keeps Safari from zooming on focus. The composer's pickers grow by a pixel on
  phones; the user judges how that looks.
- **Tabs (APG, automatic activation).** In the wide layout:
  - `.group-body` gets `role="tabpanel"`, `id={`tabpanel-${group.id}`}`, and
    `aria-labelledby` the active tab's id. The narrow layout, which has no
    `tablist`, keeps no tab roles. `FileView` and `ImageView` drop their inner
    `role="tabpanel"`; their `section` regions stay.
  - Each tab button gets `id={`tab-${group.id}-${i()}`}` and
    `aria-controls={`tabpanel-${group.id}`}`.
  - Roving focus: the selected tab has `tabIndex` 0, the others -1; the close
    button of an unselected tab has `tabIndex` -1, so Tab moves from the
    selected tab to its close button, then to the strip's actions. Clicks are
    unchanged.
  - Keys on a tab: Left and Right move to the previous and next tab of the
    strip, wrapping; Home and End to the first and last. The key activates the
    tab (`activate`) and focuses its button. Each handled key calls
    `preventDefault`.
  - After any close, by key or click, the close handler runs `flush()` and
    focuses the active tab of the layout's focused group, found by its id.
    `withoutTab` already picks that group: the same one when it survives, the
    first one when the closed tab was its last.
- **Requirements:** **Web access** changes (below). **Touch screens** ("focusing
  a text field does not zoom the page") now holds by field size. **Subscription
  billing** and **Settings shown are settings used** hold for settings files as
  well as the environment; their text already states the outcome, so it stays.

## Check your assumptions

1. **Tailscale down at startup.**
   - **Plan:** when the Tailscale address cannot be bound as Ox starts, Ox
     serves the local address alone and logs why; the phone reaches Ox again
     after the next Ox restart. The **Web access** requirement gains a
     sentence saying so (text under Requirement changes).
   - **Alternative:** keep the requirement as written, which promises the
     Tailscale address whenever `tailscale_ip` is set, and leave the limit
     undocumented.

## Test plan

- Sessions pass the blank `env` and `apiKeyHelper`: Claude harness,
  `TestClaudeRunsAsAnOxSession` extends its `--settings` decode to assert
  `apiKeyHelper` is `""` and `env` holds every name in `overrides` as `""`.
- Titling passes it: Claude harness, `ask_test.go`'s existing argument check
  asserts the same `--settings` value.
- Model discovery passes it: Claude harness, `TestClaudeModelList`'s stand-in
  records its arguments, and the test asserts the same `--settings` value.
- A project's settings file changes neither account, provider, nor effort:
  live, a new `TestLive` section "project settings" that creates a second
  workspace in its own temp directory holding `.claude/settings.json` with
  `env` `ANTHROPIC_API_KEY: "sk-ant-invalid"`, `CLAUDE_CODE_USE_BEDROCK: "1"`,
  `CLAUDE_CODE_EFFORT_LEVEL: "max"`, and `apiKeyHelper: "echo
  sk-ant-invalid"`. A manual-mode Haiku session at effort `low` is asked to run
  `echo $CLAUDE_EFFORT` with Bash, allowed with `allow`; the tool result reads
  `low` and the turn reaches idle with no error update.
- Framing: relay, new `TestRelayRefusesFraming` in `cmd/ox/main_test.go`:
  `GET /` accepted, `GET /` from a foreign host (403), and `POST /rpc` to an
  unknown connection (503) each carry both headers. No existing test covers
  response headers across routes.
- Tailscale bind: relay, new `TestListenWithoutTailscale`: `listen` with
  `127.0.0.1:0` and `192.0.2.1:17840` (a documentation address no host holds)
  returns one listener whose `addr` is `127.0.0.1:0` and no error; `listen`
  with a local address already bound by the test returns an error. No
  existing test reaches binding.
- Viewport: e2e, new test in `session.spec.ts` next to the manifest test: the
  `meta[name=viewport]` content has neither `maximum-scale` nor
  `user-scalable=no`.
- Fields at 16px and no zoom on focus: the user's phone, on the composer
  prompt, the composer's model and effort selects, and a dialog's text field;
  pinch-zoom enlarges the page. Specs cannot observe iOS's focus zoom.
- Tabs, e2e in `workspace.spec.ts`'s wide `describe` (the one with the
  1600×900 viewport), each its own test:
  - With Chat and two file tabs, Right from the focused Chat tab focuses and
    selects the next tab, Left from the first wraps to the last, Home and End
    reach the ends (`toBeFocused`, `aria-selected`).
  - Only the selected tab is in the Tab order: Tab from outside the strip
    lands on the selected tab.
  - Each tab's `aria-controls` names a `tabpanel` labelled by the selected
    tab's name (`getByRole("tabpanel", { name: "a.txt" })`).
  - Enter on a file tab's Close button closes it and focuses the tab now
    selected in that group; closing a group's last tab focuses the Chat tab.
- Existing specs that find the file's content through `getByRole("tabpanel")`
  inside the File region (`workspace.spec.ts` `pane`, line 1197;
  `session.spec.ts:2213`) switch to the File region or the group's tabpanel.

## Implementation plan

1. `internal/claude/claude.go`: extend `overrides` with the `ANTHROPIC_`
   names above; add `flagSettings`; pass it in `startProcess` (replacing the
   literal) and `discoverModels`. `internal/claude/ask.go`: pass it. Update
   the claude tests.
2. `internal/server/live_test.go`: the "project settings" section.
3. `docs/harnesses/claude-code.md` §1: the settings-file facts from the probes,
   with the version; `--settings` `env` blanks outrank project files.
4. `cmd/ox/main.go`: the framing wrapper in `handler`; `listen` and `main`'s
   use of it. `cmd/ox/main_test.go`: the two tests.
5. `docs/architecture.md` Web UI: the Tailscale listener bullet says a failed
   Tailscale bind leaves the local address serving until the next start; the
   host-and-origin bullet adds that every response refuses framing.
6. `docs/functional-requirements.md`: **Web access** as approved.
7. `cmd/ox/web/index.html` and `cmd/ox/web/src/style.css`: viewport, touch
   block font sizes and comment. The e2e viewport test.
8. `cmd/ox/web/src/TabArea.tsx`, `cmd/ox/web/src/FileView.tsx`: tab roles,
   ids, roving focus, keys, focus after close. The tab specs and the
   `tabpanel` spec updates.

## Requirement changes

- **Changed:** **Web access.**
  - Old: "The web UI answers only requests addressed to Ox's local or
    configured hosts. When the user configures `tailscale_ip`, Ox also serves
    the web UI on that Tailscale address, at a port that stays the same across
    restarts and local port changes, and prints that URL at startup."
  - New: "The web UI answers only requests addressed to Ox's local or
    configured hosts. When the user configures `tailscale_ip`, Ox also serves
    the web UI on that Tailscale address, at a port that stays the same across
    restarts and local port changes, and prints that URL at startup. When that
    address is unavailable as Ox starts, Ox still serves the local address and
    says why, and serves the Tailscale address again from its next start."

## Documentation updates

- `docs/harnesses/claude-code.md` §1 Environment: settings files' `env` and
  `apiKeyHelper` precedence, and the `--settings` blanks.
- `docs/architecture.md` Web UI: framing headers; Tailscale bind failure.
