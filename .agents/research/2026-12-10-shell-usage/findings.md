# Shell tool usage after #603

Scope: every `shell` and `shell_process` call recorded in `~/.local/state/ox/ox.db` (`events` table) from 2026-12-10T17:00Z to 17:27:37.1Z, about 20 sessions and 140 `shell` calls. No Ur session ran in the window. `pressure-test.md` checks and revises these findings.

Scripts: `python3 -I dump.py SINCE [UNTIL]` (ISO UTC) writes `calls.json` beside it from the local event store; `stats.py`, `bg.py`, and `size.py` read `calls.json` and produce the numbers below. `calls.json` stays local.

Outcome counts: 106 exited inline, 19 promoted after the 5 s inline wait, 15 started with `background: true`. Two inline commands exited nonzero; one completion's output hit the 16 KiB retention cap.

## Findings and recommendations

1. **The fixed 5 s inline wait splits ordinary commands.** The 19 promoted commands finished 7–42 s after launch, most under 25 s (curl loops, `gh api`, Playwright screenshots, sqlite). Session `9KqV9wiobXB` (Claude Code, Sonnet) polled with `shell_process read` (four reads in 21 s on `jJ7EjWrtM6T`) and ran `sleep 12/15/20; ls …` commands to wait on files, which promoted in turn; `dWnWMoEXfg4` duplicated `fnf3iAfAK4f`'s output. Claude Code's own Bash blocks 2 minutes by default and accepts up to 10. `inlineWait` is `internal/server/shell.go:80`.
   Recommendation: an optional wait argument on `shell` (bounded), a longer default, or both.

2. **A completion is delivered after the agent already saw the exit.** When `shell_process read` returns `exited`, the completion still arrives with the full output (`W6wT3kKLD2P`, `cUPfqSy5dwq`, `PPwUHpQb7gF`). `suppress` (`shell.go:445`) is set only on turn interrupt. A `stop` the agent requested also yields a completion, which can wake an idle session.
   Recommendation: suppress the completion once the agent has observed the exit through `read`, and for processes the agent itself stopped.

3. **Results spend over half their bytes on bookkeeping.** Of 387k result characters, 182k (47%) are output, 138k (36%) the echoed command, about 33k JSON HTML escaping (`json.Marshal` writes each `&`, `<`, `>` as a six-character `\u00XX` escape), the rest timestamps and structure. `shellJSON` is `shell.go:123`.
   Recommendation: inline result as plain text (exit status, then output); echo the command only in `list` and completions; `SetEscapeHTML(false)` wherever JSON stays.

4. **Claude sessions must ToolSearch for `shell` before first use.** Built-in Bash is disabled and `mcp__ox__shell` is deferred behind tool search, so most Claude sessions open with a ToolSearch call; resumed session `dhWJMNB5VJX` called `Bash` from memory first and got "Bash is disabled". Claude Code honors `alwaysLoad: true` on a server config and `_meta: {"anthropic/alwaysLoad": true}` on a tool (https://code.claude.com/docs/en/mcp). Ox sets neither.
   Recommendation: mark `shell` and `shell_process` always-load.

5. **Minor: `read_session` renders completions as raw escaped JSON** (`Shell process X: {"process_id":…}`), hard to read when one agent reviews another. The web client renders them properly.

## Ruled out

- Stop latency: SIGTERM, 2 s grace, SIGKILL (`internal/shellproc/process.go:71`). Observed 16–19 s gaps were Pi delivering the completion at its next steering point.
- Claude Code frames mid-turn completions as "The user sent a new message while you were working"; Ox's content line marks it as data, and no agent misread one.

## Good usage seen

`f8MJV54a8Ps` (Pi, Astra): background for long jobs, `> log 2>&1; tail -N log; exit $r`, stops its own relays, never polls. `dhWJMNB5VJX`: background `gh pr checks --watch` and lets the completion wake it.
