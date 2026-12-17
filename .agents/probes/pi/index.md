# Pi 1.10.0 probes

Each `CASE.jsonl.gz` contains `[elapsed_ms, channel, value]` records. Time is
monotonic from the start of that case, not of each process. `exec` records
the argv, working directory and complete replacement environment immediately
before launch. `stdin`, `stdout` and `stderr` preserve the lines, including
their terminators. Null stdin means close. `exit` uses Python's return code
(negative for signal termination).

`write` records fixture paths and contents. `file` records inspected paths
and contents (null for absent). `/v1/chat/completions` is the raw request
body. `sse` and `error` record the loopback replies. Only a comparison with
the dummy token is logged for authorization. The final `file` in `mcp` is
the server transcript: `<` from Pi and `>` to Pi.

From this directory:

```sh
python3 show.py sessions
python3 show.py tools stdout
python3 show.py resources /v1/chat/completions
python3 show.py mcp file
```

Without channel names `show.py` prints an abbreviated timeline with original
line numbers. With channels it prints the full values. `run.py` contains the
commands, provider script and fixtures. To replay specific cases without
replacing the captures, from this directory:

```sh
runner="$PWD/run.py"
(cd "$(mktemp -d)" && python3 "$runner" tools mcp)
```

With no arguments the runner executes all current cases. Each gets a new
home, temporary directory, project, agent directory and loopback server.
Related launches within a case share the fixture, e.g. reopening a session.

| Cases | Evidence |
| --- | --- |
| `startup` | Timing from `exec` to first reply (lines 8–11, 14–17, 20–23); silence, prompt first, malformed input, CRLF |
| `environment`, `environment_literal` | Home and directory overrides; `$PROBE_KEY` vs bare name, child shell environment |
| `term`, `interrupt`, `term_text`, `interrupt_text`, `eof_text` | SIGTERM, SIGINT and EOF during a held response; idle signal checks |
| `sessions` | File snapshots, session commands (8–116), restarts from original and other directories (117–272), deleted original (273–332) |
| `models`, `bad_level`, `bad_model`, `unknown` | CLI list and selection, RPC changes, thinking deltas, unknown values |
| `image`, `image_invalid`, `queueing` | PNG, rejected image data control, plain and queued prompts during streaming |
| `read` | One read and two answer fragments (11–51); same PID and split emoji (52–73) |
| `tools`, `expanded` | Commands, tool inventory, overlapping calls, failures, permission-free execution, usage, final answer; expanded inventory and line sizes |
| `retry`, `errors` | Rate limit recovery, retry exhaustion, HTTP 401/429/503 without retries |
| `abort_text`, `partial`, `abort_tool`, `pre`, `post` | Abort with queued prompt, partial call, running tool, compaction before prompt reply and after answer |
| `background` | Detached shell child with a file barrier after settlement |
| `mcp` | CLI configuration, default and direct exposure, handshake, tool dispatch and timeout |
| `resources`, `resources_parent` | Instruction order, project approval, extension, template and skill in working directory vs parent |
| `no_auth`, `missing_key` | Empty agent configuration and missing key variable |
| `modes` | Print and JSON output, success and provider failure |

`pre_draft` and `post_draft` retain the initial compaction captures. The
driver waited for `auto_compaction_start` rather than `compaction_start` and
timed out. They are not evidence for the abort sequences; `pre` and `post`
are the corrected runs.
