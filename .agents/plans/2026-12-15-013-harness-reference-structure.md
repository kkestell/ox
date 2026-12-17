# One structure for the harness references

## Goal

`docs/harnesses/pi.md`, `claude-code.md` and `antigravity.md` answer the same questions under the same headings, in the same order. Every answer is observed behavior with the version it was observed in. Where a harness lacks a facility, the section states the observation that shows it, such as the tool list a provider request carried. No section is empty and none says "not applicable".

## Shared structure

Each file has the same front matter keys (`covers`, `does_not_belong`), a title naming the harness, and one intro paragraph giving the version, platform, account or provider, and probe setup. Then these H2 sections, in this order. Each answers the questions listed under it.

1. **Launch.** Command and flags. Environment variables it reads. Working directory. How many conversations one process serves. What closing stdin does. What SIGTERM and SIGINT do, with exit codes.
2. **Wire protocol.** Framing on stdin and stdout. What goes to stderr. How responses are matched to requests. Which records arrive unsolicited. Line lengths seen.
3. **Startup.** The handshake, if any, and what it returns (models, commands, capabilities). What the process does before or without it. How long it takes.
4. **Conversations.** Creating, resuming, forking and closing. Conversation IDs. Where they are stored. What survives a new process, a changed directory and a deleted directory.
5. **Models and effort.** Listing models. Choosing at launch and at runtime. Effort or thinking levels. Responses to unknown values.
6. **Prompts.** The prompt record. Content types, including images. What shows the harness took the prompt. What happens to a prompt sent during a turn.
7. **Output.** Streamed text and thinking. Complete messages. What repeats. Where the final answer is.
8. **Tool calls.** Call and result records. How IDs connect them. Parallel calls and their order. Failed calls.
9. **End of work.** What marks the end of a turn. What marks idle. Work after the end: automatic turns, compaction and retries.
10. **Interrupt.** The mechanism and its reply. Orderings during text, a running tool, a pending permission request and a prompt not yet taken. Whether the next prompt works.
11. **Permissions.** Which calls ask and which run without asking. The request and the answers. Deny. A request held unanswered.
12. **Questions.** A tool that asks the user. Its record and answer. Decline and cancel.
13. **Background work and schedules.** Background commands, timers and recurring jobs. What they emit. How they affect the end of work.
14. **Subagents.** How they start. How their records appear. Permissions inside them.
15. **MCP servers.** Configuration. The handshake the server sees. Tool naming, call metadata and results. Timeouts.
16. **Instructions and customization.** Instruction files loaded and their order. Skills, slash commands, custom agents, plugins and extensions.
17. **Usage and limits.** Tokens, context in use and context window. Cost. Rate limits and quota commands.
18. **Errors and exit.** Startup, authentication and provider failures. Exit codes. Pipe behavior.
19. **Other modes.** Non-interactive and one-shot modes.

H3 headings come only from this list, used where the harness has the thing:

- Launch: `Flags`, `Environment`
- Wire protocol: `Records` (an index of record types, each linking to the section that describes it)
- Conversations: `Storage`
- Tool calls: `Built-in tools`
- Instructions and customization: `Instruction files`, `Skills and commands`, `Custom agents`
- Other modes: one H3 per mode, named after the mode

No numbering in headings.

## Conventions

- One version line in the intro. An item observed in a different version carries its own, such as `(2.1.331)`.
- Samples are whole lines unless labeled as fragments. Orderings go in tables or numbered lists.
- Probe names are neutral: MCP server `probe`, agents `narrow` and `wide`, skill `probe-skill`, plugin `probe`.
- No advice, no Ur design, no vendor documentation that was not run.

## Where existing content goes

`P` means a probe is needed. Partial entries need probes for what they lack.

| Section | Pi | Claude Code | Antigravity |
| --- | --- | --- | --- |
| Launch | Starting Pi; P: environment, signals | 1. Launch (Flags, Environment, Behavior of `-p`), Stopping | ACP launch; P: environment, signals |
| Wire protocol | Commands (framing) | 2 and 3 intros, control envelope; Records from section 3 | P: framing, stderr |
| Startup | `get_state`; P: timing, what precedes it | Initialize | Initialize |
| Conversations | P: sessions, `--session`, `--fork`, RPC session commands | Session IDs, `--resume` notes from Stopping, 10. Transcripts | Sessions; P: storage |
| Models and effort | P: `--list-models`, runtime change, thinking levels | Initialize model notes, `set_model`, `apply_flag_settings` | Models and thinking levels, `agy models` |
| Prompts | Commands (`prompt`); P: images, prompt during a turn | User messages, When a prompt is taken | Prompts, Images, Prompts while a turn is open |
| Output | One read and one answer | `stream_event`, `assistant` | Prompts (chunks, thought chunks) |
| Tool calls | One read and one answer; P: parallel calls, failures, Built-in tools | `user` (tool results), MCP ordering, 13. Built-in tool names; P: parallel calls | Permissions (call records); P: Built-in tools from the headless `init` list |
| End of work | `agent_end`/`agent_settled`; P: retries | When a turn ends, `result`, `command_lifecycle` | Prompt response; Background section |
| Interrupt | Interruption; P: during a running tool, next prompt | Interrupt; P: during a pending `can_use_tool` | Interrupt, Questions (cancel); P: during text |
| Permissions | P: a `bash` and `write` call with no client record | `can_use_tool`; P: request held unanswered | Permissions |
| Questions | P: tool list in the provider request | `AskUserQuestion` | Questions |
| Background work and schedules | P: a backgrounded `bash` command | 8. Background work and schedules | Background commands and schedules |
| Subagents | P: tool list in the provider request | 7. Subagents | Custom agents (`invoke_subagent` absent); P: default agent |
| MCP servers | P: `pi mcp`, an MCP server without `--no-mcp` | `--mcp-config` notes from Launch; P: timeouts | MCP servers, Tool call timeout |
| Instructions and customization | P: context files, skills, extensions, seen in the provider request | Instruction files from Launch, 11. Skills and commands, plugins | Instructions, Skills and commands, Custom agents |
| Usage and limits | P: usage records and RPC stats | 9. Usage and cost, `rate_limit_event` | Usage |
| Errors and exit | Closing stdin; P: provider error, bad model, missing auth | 6. Errors and process I/O | P: startup failures, exit codes |
| Other modes | P: `--mode json`, `-p` | 12. One-shot calls | Headless, `--settings` |

## Steps

### 1. Restructure without new claims

One session moves the existing content of all three files into the shared structure. It adds no claims and drops none. Each `P` cell becomes a list of open questions in this plan's probe lists below, not text in the doc.

Done when:

- The heading check (Verification) reports identical H2 lists.
- Every sentence in the old files appears in the new ones, reworded at most for placement. A side-by-side sentence list shows no losses.
- Links still resolve: the internal anchors in `claude-code.md`, `docs/roadmap-2.md`, and `.agents/plans/2026-12-15-012-conversation-with-pi.md`, whose `pi.md#starting-pi` becomes `pi.md#launch`.

### 2. Probe each harness

Three independent sessions, one per harness, run in parallel after step 1 lands. Each touches only its own doc and its own log directory, `.agents/probes/<harness>/`, holding the commands and raw output of every probe. Each closes every `P` for its harness and adds nothing outside the probe list.

Each probe runs in a new temporary home, config directory and project, with no process or state left from an earlier probe.

**Pi.** Uses the loopback provider from `pi.md` Setup. It costs no usage. The provider sees each request body, so the system prompt, context files, skills and tool list are read from the request, and the provider scripts any tool call. The RPC commands to exercise come from Pi's installed `docs/rpc-commands.md`, and each one cited in the doc is run.

**Claude Code.** Uses the subscription with Haiku, as earlier probes did. Open items: interrupt during a pending `can_use_tool`, a `can_use_tool` held unanswered for 240 and 600 seconds, parallel tool calls, and an MCP call that replies after 150, 300 and 900 seconds.

**Antigravity.** Uses the personal subscription at Gemini 4 Hydrogen Low. Open items: framing and stderr, environment variables, SIGTERM and SIGINT, startup failures and exit codes, interrupt during text, subagents with the default agent, conversation storage under `~/.gemini/antigravity-cli/`, and the built-in tool list.

Done when every `P` for the harness is answered in its doc, each new claim matches a log in `.agents/probes/<harness>/`, and the doc carries the version each probe ran.

### 3. Review

Read each doc against its probe logs. Run the heading check. Check that no section is empty and none contains advice or unrun documentation.

## Verification

Heading check, run from the repository root:

```sh
cd docs/harnesses
for f in pi.md claude-code.md antigravity.md; do
  awk '/^```/{c=!c} !c && /^## /' "$f" > "/tmp/h2-$f"
done
diff /tmp/h2-pi.md /tmp/h2-claude-code.md && diff /tmp/h2-pi.md /tmp/h2-antigravity.md
```

It passes when both diffs are empty. H3 headings are checked by reading against the allowed list.

## Cost

Pi probes are free. Claude Code and Antigravity probes spend the user's subscription usage; the hold tests take 10 to 15 minutes each of wall time but few tokens. Step 1 is mechanical and needs no probes.

## Not covered

Linux behavior, versions other than those installed, and real-provider behavior for Pi.
