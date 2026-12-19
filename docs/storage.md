---
covers: >-
  The files and Keychain items Ox keeps, where they live, and what archiving or
  deleting a session leaves behind.
does_not_belong:
  - >-
    What the web client shows or asks when a session is archived or deleted,
    which docs/dev/web-client.md covers.
  - >-
    When oxd refuses an operation, and why, which docs/dev/protocol.md covers.
  - >-
    What config.json holds, which docs/configuration.md covers.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# Files and storage

`oxd` stores workspaces, session transcripts, attached images, worktree records,
and pairing credentials in standard XDG directories on your Mac.

## Ox files

| File                      | Default location                                                                                                                | `oxd` flag      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| Configuration             | `$XDG_CONFIG_HOME/ox/config.json` (`~/.config/ox/config.json`)                                                                  | `-config`       |
| Skills                    | `$XDG_CONFIG_HOME/ox/skills/` (`~/.config/ox/skills/`)                                                                          |                 |
| Database                  | `$XDG_STATE_HOME/ox/ox.db` (`~/.local/state/ox/ox.db`)                                                                          | `-db`           |
| Skill records             | `$XDG_STATE_HOME/ox/agents/` (`~/.local/state/ox/agents/`)                                                                      |                 |
| Pairing                   | `$XDG_STATE_HOME/ox/pairing.json` (`~/.local/state/ox/pairing.json`)                                                            | `-pairing`      |
| Socket                    | `$XDG_RUNTIME_DIR/ox/oxd.sock`, or `$XDG_STATE_HOME/ox/oxd.sock` (`~/.local/state/ox/oxd.sock`) when `XDG_RUNTIME_DIR` is unset | `-socket`       |
| Shell output              | `$XDG_STATE_HOME/ox/shell-output/` (`~/.local/state/ox/shell-output/`)                                                          | `-shell-output` |
| Session worktrees         | `$XDG_DATA_HOME/ox/worktrees/` (`~/.local/share/ox/worktrees/`)                                                                 | `-worktrees`    |
| Claude's generated plugin | `$XDG_DATA_HOME/ox/plugin/` (`~/.local/share/ox/plugin/`)                                                                       | `-plugin`       |
| Pi's generated extension  | `$XDG_DATA_HOME/ox/pi/ox.js` (`~/.local/share/ox/pi/ox.js`)                                                                     | `-pi`           |
| `agy`'s custom agent      | `$XDG_DATA_HOME/ox/agy/` (`~/.local/share/ox/agy/`)                                                                             | `-agy`          |
| `oxd` log                 | `$XDG_STATE_HOME/ox/oxd.log` (`~/.local/state/ox/oxd.log`)                                                                      |                 |
| `ox` log                  | `$XDG_STATE_HOME/ox/ox.log` (`~/.local/state/ox/ox.log`)                                                                        |                 |
| Installed binaries        | `$XDG_DATA_HOME/ox/bin/` (`~/.local/share/ox/bin/`)                                                                             |                 |
| Launch agents             | `~/Library/LaunchAgents/org.kestell.oxd.plist` and `org.kestell.ox.plist`                                                       |                 |

- **Pairing:** holds the self-signed TLS certificate, private key, and 32-byte
  secret created when `remote_port` is first configured.
- **Shell output:** the full output of each command an agent runs with the
  [`shell` tool](tools.md#shell), removed when the session is archived or
  deleted, when the process leaves the session's list, or when `oxd` starts.
- **Logs:** the launch agents `make install` loads append each run's output to
  `oxd.log` and `ox.log`.
- **Installed binaries and launch agents:** see
  [Install Ox](installation.md#install) to install or update them.
- **Generated files:** `oxd` regenerates Claude's plugin, Pi's extension, and
  `agy`'s custom agent at startup, the plugin from your installed skills.

## Browser storage

Unsent prompts are local to the browser and relay origin. Local storage holds
one entry per unsent prompt: `ox.prompt.session.<session>` for an existing
session or `ox.prompt.draft.<id>` for a nonblank new-session draft. Draft
entries hold the form and creation time that orders the drafts. Each page writes
only the prompts edited in it, so edits to different prompts at one origin are
kept independently and the last edit to the same prompt wins. Entries hold
prompt text and ordered image keys; IndexedDB holds the corresponding image
bytes, not daemon image IDs. Deleting a session removes its unsent prompt;
removing a workspace removes its local new-session drafts. A prompt being sent
stays saved until `oxd` accepts it.

Local storage also holds `ox.tabs`, the desktop
[tab layout](files.md#arrange-tabs) for each session, including open tabs, split
positions and the focused tab. Deleting a session removes its layout.

## Keychain items

| Platform | Service / Account                                       | Purpose                                                |
| -------- | ------------------------------------------------------- | ------------------------------------------------------ |
| Mac      | macOS login Keychain (`com.kkestell.ox` / `openrouter`) | OpenRouter API key used by Auto mode's decision model. |

## Native conversations

`ox.db` stores Ox's own complete transcript history, attached images, tool
outputs, and metadata. Each harness also keeps its native conversation state on
disk so parked sessions resume cleanly:

- **Claude Code:** transcripts under `~/.claude/projects/` by default, or
  `$CLAUDE_CONFIG_DIR/projects/`.
- **Pi:** session files under `~/.pi/agent/sessions/` by default, grouped by
  working directory. Pi's `sessionDir` setting or `PI_CODING_AGENT_SESSION_DIR`
  can put them elsewhere.
- **Antigravity CLI:** `agy`'s conversations under `~/.gemini/antigravity-cli/`.

## Session cleanup

| Action      | In `ox.db`                                                                   | Each worktree owned by the session or its descendants | Harness's files |
| ----------- | ---------------------------------------------------------------------------- | ----------------------------------------------------- | --------------- |
| **Archive** | The session and its descendants are kept, archived.                          | The folder is normally removed; the branch stays.     | Kept            |
| **Delete**  | The session and its descendants, with their history and images, are deleted. | The folder is removed; the branch stays.              | Kept            |

Removing a worktree deletes ignored files too. Changes to those files are not on
the branch. See
[Finish or restore work in a worktree](teamwork.md#finish-or-restore-work-in-a-worktree)
before removing one. Archiving or deleting a child leaves any worktree it
borrows from an ancestor in place.

If archiving reports incomplete worktree cleanup, some or all of the folder's
contents can remain. A session in a workspace's own folder, rather than a
worktree, leaves that folder in place.
[`session/destroy`](dev/protocol.md#sessiondestroy) and
[`session/archive`](dev/protocol.md#sessionarchive) state when `oxd` refuses to
remove a worktree that holds work, and
[`session/unarchive`](dev/protocol.md#sessionunarchive) how a session's worktree
is restored before it becomes available again.
