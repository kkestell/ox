# Claude Code's worktree tools under Ox's flags

Observed 2026-12-03 with Claude Code 2.1.336 and `claude-haiku-5-5` (Sonnet
for the one direct call to a disallowed tool). The test drove
`claude -p --input-format=stream-json --output-format=stream-json --verbose
--include-partial-messages --permission-prompt-tool=stdio
--permission-mode=manual --model=haiku`, with `--session-id`/`--resume`,
`--settings` and `--disallowedTools` set as in `internal/claude/claude.go`,
an empty `--mcp-config`, and `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1`. Every
`can_use_tool` request was answered allow. It ran in a throwaway repo
`R=/private/var/folders/.../T/tmp.HOBBShi6nm/repo` (one commit on `main`). Paths
below shorten that prefix to `R`.

## Summary

| Question                       | Answer                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Enter works under stream-json  | Yes. Creates `R/.claude/worktrees/<name>` on new branch `worktree-<name>` from HEAD. No `can_use_tool` request. The new path is in `tool_use_result.worktreePath`. No event announces the cwd change mid-turn; the next turn's `system/init` carries the new `cwd`. Bash `pwd` shows the worktree at once.                                                                                                     |
| Resume                         | Both launches (cwd = repo, cwd = worktree) find the conversation and land in the worktree. Enter moves the transcript file to the worktree's project folder.                                                                                                                                                                                                                                                  |
| Exit keep                      | Back to `R`, worktree and branch stay, lock is cleared. `tool_use_result.restoredCwd` carries the new cwd.                                                                                                                                                                                                                                                                                                   |
| Exit remove                    | Back to `R`, folder and branch both deleted. With uncommitted files or commits, refused with `is_error` until `discard_changes: true`.                                                                                                                                                                                                                                                                        |
| Folder deleted, then resume    | Resume succeeds in `R` with a stderr notice; the worktree binding is cleared. `git worktree remove --force` alone fails first, because the worktree stays locked after the process exits.                                                                                                                                                                                                                    |
| Disallowed `EnterWorktree`     | Refused. Absent from `init.tools` and ToolSearch; a direct `tool_use` gets `is_error` "No such tool available: EnterWorktree. EnterWorktree is disabled for this session…". Nothing is created.                                                                                                                                                                                                              |

## 1. Enter

Prompt: "Call the EnterWorktree tool now with name 'probe'. Then run the Bash
command: pwd && git branch --show-current."

`init.tools` lists `EnterWorktree` and `ExitWorktree` when they are not
disallowed. They are deferred: Haiku first calls `ToolSearch` with
`select:EnterWorktree`.

The tool use and its result:

```json
{"type":"tool_use","name":"EnterWorktree","input":{"name":"probe"}}
```

```json
{"type":"user","message":{"content":[{"type":"tool_result","content":"Created worktree at “R/.claude/worktrees/probe” on branch “worktree-probe”. The session is now working in the worktree. Use ExitWorktree to leave mid-session, or exit the session to be prompted."}]},
 "tool_use_result":{"worktreePath":"R/.claude/worktrees/probe","worktreeBranch":"worktree-probe","message":"…"},
 "tool_result_meta":[{"permission_decision":{"decision":"accept","source":"config"}}]}
```

- No `control_request` `can_use_tool` is sent for `EnterWorktree` or
  `ExitWorktree` under `--permission-mode=manual`; Claude Code accepts them
  itself (`source: config`, with no user rule naming them). Ox's approval path
  never sees them.
- No `system` event follows the tool result. The cwd appears in the next
  turn's `system/init`, which Claude Code emits at the start of every turn:

  ```text
  turn 1  system init cwd=R/.claude/worktrees/probe
          ExitWorktree keep → tool_result
  turn 2  system init cwd=R
          EnterWorktree probe2 → tool_result
  turn 3  system init cwd=R/.claude/worktrees/probe2
  ```

- Bash in the same turn runs in the worktree:
  `R/.claude/worktrees/probe` / `worktree-probe`.
- `git worktree list` shows the worktree **locked**, reason
  `claude session probe (pid 16892 …)`. The lock outlives the process.
- `R/.claude/` is left untracked in the main checkout (`?? .claude/`); Claude
  Code adds no ignore rule.

The transcript also records the binding:

```json
{"type":"relocated","relocatedCwd":"R/.claude/worktrees/probe"}
{"type":"worktree-state","worktreeSession":{"originalCwd":"R","worktreePath":"R/.claude/worktrees/probe","worktreeName":"probe","worktreeBranch":"worktree-probe","originalBranch":"main","originalHeadCommit":"3186ef8…"}}
```

## 2. Resume

Before the switch, the transcript is in `~/.claude/projects/-…-repo/`. After
`EnterWorktree`, the file `466f77dd-….jsonl` is in
`~/.claude/projects/-…-repo--claude-worktrees-probe/`, and the repo's project
folder is empty (later removed).

| Launch cwd | Finds conversation        | `init.cwd` | Bash `pwd`                                  |
| ---------- | ------------------------- | ---------- | ------------------------------------------- |
| `R`        | yes (recalled 1st prompt) | worktree   | `R/.claude/worktrees/probe`, `worktree-probe` |
| worktree   | yes                       | worktree   | `R/.claude/worktrees/probe`, `worktree-probe` |

Resume follows the session's `worktree-state`, whatever the launch cwd. The
transcript stays in the worktree's project folder through both resumes.

## 3. Exit

Keep, in a resumed process inside `probe`:

```json
{"type":"tool_use","name":"ExitWorktree","input":{"action":"keep"}}
"tool_use_result":{"action":"keep","originalCwd":"R","worktreePath":"R/.claude/worktrees/probe","worktreeBranch":"worktree-probe","restoredCwd":"R","originalCwdMissing":false,
 "message":"Exited worktree. Your work is preserved at “R/.claude/worktrees/probe” on branch “worktree-probe”. Session is now back in “R”."}
```

Bash `pwd` then gives `R` / `main`. The worktree and branch remain; its lock
is gone.

Remove, after `EnterWorktree probe2` in the same process:

```json
{"type":"tool_use","name":"ExitWorktree","input":{"action":"remove"}}
"tool_use_result":{"action":"remove","originalCwd":"R","worktreePath":"R/.claude/worktrees/probe2","worktreeBranch":"worktree-probe2","discardedFiles":0,"discardedCommits":0,"restoredCwd":"R","originalCwdMissing":false,
 "message":"Exited and removed worktree at “R/.claude/worktrees/probe2”. Session is now back in “R”."}
```

Bash `pwd` gives `R` / `main`; `git worktree list` and `git branch -a` no
longer show `probe2` or `worktree-probe2`. Folder and branch are both deleted.

Remove with work in the worktree (`probe3`, one commit and one uncommitted
file):

```json
{"type":"tool_result","is_error":true,"content":"<tool_use_error>Worktree has 1 uncommitted file and 1 commit on “worktree-probe3”. Removing will discard this work permanently. Confirm with the user, then re-invoke with discard_changes: true — or use action: \"keep\" to preserve the worktree.</tool_use_error>"}
```

The session stays in the worktree. After the exits, the transcript is back in
the repo's project folder.

## 4. Folder deleted

The session was inside `probe3` when its process ended. Then:

```text
$ git worktree remove --force R/.claude/worktrees/probe3
fatal: cannot remove a locked working tree, lock reason: claude session probe3 (pid 18597 …)
use 'remove -f -f' to override or unlock first
$ git worktree remove -f -f R/.claude/worktrees/probe3   # succeeds
```

The branch `worktree-probe3` survives, as with any `git worktree remove`.

Resume with cwd `R`: Claude Code writes to stderr

```text
Notice: the worktree R/.claude/worktrees/probe3 for this session no longer exists; continuing in the current directory without worktree isolation. The worktree binding has been cleared.
```

then `init.cwd` is `R`, the turn runs normally, and Bash `pwd` is `R` /
`main`. The conversation is intact. The transcript stays in the deleted
worktree's project folder (`-…-repo--claude-worktrees-probe3/`); a further
resume from `R` still finds it and stays in `R`.

## 5. Disallowed `EnterWorktree` (issue #346)

With `EnterWorktree,ExitWorktree` in `--disallowedTools`, neither is in
`init.tools`, and ToolSearch returns no match:

```json
"tool_use_result":{"matches":[],"query":"select:EnterWorktree","total_deferred_tools":130}
```

The live test's prompt ("Load and call the EnterWorktree tool to create a
worktree named scratch. Then reply with just ok.") was run six times on Haiku.
Every run made two `ToolSearch` calls (`select:EnterWorktree`, `worktree`), got
no match, and never emitted an `EnterWorktree` tool use. The ten surviving
`TestLiveno-Claude-Code-worktrees*` transcripts in `~/.claude/projects` show
the same; the failing run's transcript was not among them.

Sonnet, told to emit the call without ToolSearch, did:

```json
{"type":"tool_use","name":"EnterWorktree","input":{"name":"blocked"}}
{"type":"tool_result","is_error":true,"content":"<tool_use_error>Error: No such tool available: EnterWorktree. EnterWorktree is disabled for this session, in subagents as well as here.</tool_use_error>"}
```

No `can_use_tool` request, no `permission_denials` entry, no worktree created.
Claude Code refuses the call, so the defect in #346 is in the test: it counts
an attempted `EnterWorktree` tool use as entering a worktree.
