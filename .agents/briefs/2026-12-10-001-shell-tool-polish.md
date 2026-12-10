# Brief: shell tool polish and agent instructions

Evidence: `research/2026-12-10-shell-usage/pressure-test.md` (authoritative; it revises `findings.md`). Read its decisions and acceptance cases before planning.

## Outcome

Agents spend fewer turns and tokens on Ox's managed shell, cleanup no longer displaces a session's final reply, and the instructions Ox gives every agent teach how to work well in Ox.

## Decisions

1. **Agent `stop` answers with the terminal result.** `shell_process stop` on a running process replies, once the process group is reaped, with the exit or signal, a requested-stop marker, and retained output, and sends no completion notice for that process. Natural exits, notices after a non-consuming `read`, a user's Stop from the Processes panel, and the session-interrupt policy keep today's behavior. Satisfy the acceptance cases in pressure-test.md finding 2 (finish already won, repeated stops, user Stop pending, stop-call cancellation or session abort, still-inline job stopped by another call).
2. **Model-facing shell results are text.** `shell` and `read` reply with a status line (`Exit 0`, `Exit 8`, `Signal 15 · stopped`, `Running · process <id>`, `Stopping · process <id>`) followed by literal retained output. Inline failure keeps `isError`. The reply does not echo the command. `list` stays structured; completions keep the command. Wherever model-facing text is still JSON, it is written without HTML escaping.
3. **`shell` loads upfront in Claude Code** via `_meta: {"anthropic/alwaysLoad": true}` on its `tools/list` entry. `shell_process` stays deferred.
4. **Completions read clearly.** `read_session` renders a shell completion as ID and outcome first, then command, then indented output (pressure-test.md finding 5). The completion notice's model-facing Content is built from the same typed fields and keeps its provenance line.
5. **Agent instructions.** Rewrite `sessionInstructions` and the `shell` / `shell_process` descriptions starting from the proposed copy in pressure-test.md, adjusted for decision 1. Keep "Never create a worktree yourself." The instructions teach: background for servers, watchers and long jobs; read a live process only for readiness; end the turn when a detached result is the next dependency instead of sleeping or polling; a command's exit status is the last command's, so preserve the status of the step being checked; the final reply carries the task outcome; a child in a parent-only turn sends a needed user decision to its parent instead of calling `notify_user`; `report_to_parent` only for decisions or results the parent can act on.
6. **The five-second inline wait stays.** No wait argument.

## Left to the plan

How decision 1 holds the stop reply on the session's owner goroutine; the exact status-line wording; which docs (`docs/dev/protocol.md`, `docs/lifecycle.md`, `docs/interface.md`, `docs/harness-support.md`) and tests change.
