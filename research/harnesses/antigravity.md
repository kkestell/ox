---
covers: >-
  Observed Google Antigravity CLI behavior in ACP and headless mode.
does_not_belong:
  - How Ox uses Antigravity, or behavior without an observed version.
---

# Google Antigravity CLI

Keep these notes up to date as we learn more about Antigravity CLI.

Source: Ur's `docs/harnesses/antigravity.md` at `c4d86d5`. The probes ran `agy`
1.5.31 on macOS in December 2026 with fresh project, configuration, and data
directories. Signed-in runs used a personal subscription and Gemini 4 Hydrogen
Low.

## Launch and framing

- `agy acp` exchanges JSON-RPC 2.0 over stdio, one object per LF. A blank or
  malformed line got no reply. An object split across writes got no reply until
  the LF. Unknown methods got `-32601`, echoing either numeric or string IDs.
- An idle process exited 0 on stdin EOF, SIGTERM, or SIGINT. Closing the stdout
  reader did not by itself end the process.
- ACP accepted `--gemini-dir <path> --app-data-dir <name>`, which placed
  configuration and data at `<path>/config` and `<path>/<name>`. Headless
  accepted `--gemini_dir` but not `--gemini-dir`, and rejected absolute paths as
  `--app_data_dir`. ACP rejected `--mode` with exit 1 and usage on stderr.
- `agy models` created updater lock and timestamp files when signed out. With
  `AGY_CLI_DISABLE_AUTO_UPDATE=true`, it created neither.

## Startup, model selection, and storage

- The process did not send an unsolicited greeting. `initialize` reported the
  `oauth-personal`, `gemini-api-key`, and `agent-platform` authentication
  methods. Model choices arrived with `session/new`, not `initialize`.
- Signed out, `initialize` succeeded but `session/new` returned `-32000`
  (`Authentication required`). Headless stream-json instead emitted a `result`
  with `status: "ERROR"` and zero turns, then exited 1.
- Signed in with `HTTPS_PROXY` pointing to a closed local port, `session/new`
  succeeded without `models`; the following `session/set_model` returned
  `-32602` (`Unknown model ID`). On a successful selection by full ID,
  `session/set_model` returned `{}` and `config_option_update` reported the
  selected family and thinking level.
- The default data directory was `~/.gemini/antigravity-cli/`. A saved exchange
  left the session ID in `conversation_summaries.db` and
  `conversations/<id>.db`, transcripts under
  `brain/<id>/.system_generated/logs/`, and an `annotations/<id>.pbtxt` file. A
  new process using that directory replayed the exchange before answering
  `session/load`.

## Prompt blocks and cancellation

In Ox's `agy` 1.6.0 probe, a `session/prompt` with two distinct text blocks
produced one response using both blocks, followed by one `end_turn`.

In Ur's 1.5.31 probe, `session/cancel` was a notification with no response of
its own. After the client sent it during a text stream, no more text arrived;
`usage_update` preceded the `session/prompt` response with `stopReason:
"cancelled"` and usage. The next prompt in the same session finished with
`end_turn`.

## Subagents

When the default agent delegated a command with `invoke_subagent`, the call
completed without `rawOutput`, and the parent waited for the child. ACP updates
and permission requests carried the parent's `sessionId`, but the child
command's `toolCallId` was prefixed with the child's UUID. The first child
command update was `pending`; the client's permission answer was followed by
`in_progress`, `completed`, and then the parent's final text and `end_turn`. The
child had its own conversation database and a record under
`brain/<parent>/.system_generated/subagents/`.
