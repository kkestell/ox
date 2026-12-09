---
owns: >-
  The files and Keychain items Ox keeps, where they live, and what archiving or
  deleting a session leaves behind.
leaves:
  configuration.md: What `config.json` holds.
  dev/protocol.md: The session operations that remove files, and when `oxd`
    refuses to remove a worktree.
---

# Files and storage

`oxd` stores workspaces, session transcripts, attached images, worktree records,
and pairing credentials in standard XDG directories on your Mac. Harnesses also
keep their own native conversation files so parked sessions can resume.

## Ox files

| File                      | Default location                                                                                                                | `oxd` flag   |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| Configuration             | `$XDG_CONFIG_HOME/ox/config.json` (`~/.config/ox/config.json`)                                                                  | `-config`    |
| Skills                    | `$XDG_CONFIG_HOME/ox/skills/` (`~/.config/ox/skills/`)                                                                          |              |
| Database                  | `$XDG_STATE_HOME/ox/ox.db` (`~/.local/state/ox/ox.db`)                                                                          | `-db`        |
| Ur conversations          | `$XDG_STATE_HOME/ox/ur/` (`~/.local/state/ox/ur/`)                                                                              | `-ur`        |
| Pairing                   | `$XDG_STATE_HOME/ox/pairing.json` (`~/.local/state/ox/pairing.json`)                                                            | `-pairing`   |
| Socket                    | `$XDG_RUNTIME_DIR/ox/oxd.sock`, or `$XDG_STATE_HOME/ox/oxd.sock` (`~/.local/state/ox/oxd.sock`) when `XDG_RUNTIME_DIR` is unset | `-socket`    |
| Session worktrees         | `$XDG_DATA_HOME/ox/worktrees/` (`~/.local/share/ox/worktrees/`)                                                                 | `-worktrees` |
| Claude's generated plugin | `$XDG_DATA_HOME/ox/plugin/` (`~/.local/share/ox/plugin/`)                                                                       | `-plugin`    |
| Pi's generated extension  | `$XDG_DATA_HOME/ox/pi/ox.js` (`~/.local/share/ox/pi/ox.js`)                                                                     | `-pi`        |
| `oxd` log                 | `$XDG_STATE_HOME/ox/oxd.log` (`~/.local/state/ox/oxd.log`)                                                                      |              |
| `ox` log                  | `$XDG_STATE_HOME/ox/ox.log` (`~/.local/state/ox/ox.log`)                                                                        |              |
| Installed binaries        | `$XDG_DATA_HOME/ox/bin/` (`~/.local/share/ox/bin/`)                                                                             |              |
| Launch agents             | `~/Library/LaunchAgents/org.kestell.oxd.plist` and `org.kestell.ox.plist`                                                       |              |

- **Pairing:** holds the self-signed TLS certificate, private key, and 32-byte
  secret created when `remote_port` is first configured.
- **Logs:** the launch agents `make install` loads append each run's output to
  `oxd.log` and `ox.log`.
- **Installed binaries and launch agents:** `make install` writes them,
  replacing the binaries and restarting both agents on each run. `make run`
  starts the installed agents that are not running.
- **Generated plugin and extension:** regenerated on `oxd` startup from your
  installed skills and Ox's built-in Pi extension.

## Browser storage

Unsent prompts are local to the browser and relay origin. Local storage holds
`ox.messages` for existing sessions and `ox.drafts` for nonblank new-session
forms and prompts, in creation order. Both hold prompt text and ordered image
keys; IndexedDB holds the corresponding image bytes, not daemon image IDs.
Deleting a session removes its unsent prompt; removing a workspace removes its
local new-session drafts. Input taken by an in-flight send or creation remains
saved until acknowledgment. Reload restores it for review, never automatic
retry.

## Keychain items

| Platform | Service / Account                                       | Purpose                                                       |
| -------- | ------------------------------------------------------- | ------------------------------------------------------------- |
| Mac      | macOS login Keychain (`com.kkestell.ox` / `openrouter`) | OpenRouter API key used by Ur and Auto mode's decision model. |

## Native conversations

`ox.db` stores Ox's own complete transcript history, attached images, tool
outputs, and metadata. Each harness also keeps its native conversation state on
disk so parked sessions resume cleanly:

- **Claude Code:** Claude's native session transcripts.
- **Ur:** JSONL files under `~/.local/state/ox/ur/`.
- **Pi:** Pi's native session files.

Deleting a session removes its rows, transcript, and images from `ox.db`, while
leaving the harness's own files on disk.

## Session cleanup

| Action        | Conversation history in `ox.db`                                                 | Managed Git worktree and branch                                                                                  |
| ------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Archive**   | Kept read-only under **Archived**; family leaves **Active** and **Workspaces**. | Worktree directory is removed after Git safety checks; the Git branch (`ox/<id>` or renamed branch) is **kept**. |
| **Unarchive** | Returns to active use (starts parked until prompted).                           | On the next prompt, the worktree is recreated from its saved branch and `.worktreeinclude` files are re-copied.  |
| **Delete**    | The session and its descendants are permanently deleted from `ox.db`.           | Worktree directory is removed after Git safety checks; the Git branch is kept.                                   |

Before removing a managed worktree, `oxd` refuses if removal would lose work:

1. The worktree has uncommitted changes or untracked files.
2. The worktree has submodule commits that are not pushed to a remote.
3. The worktree `HEAD` is detached (not on a branch).

On **Archive**, the web client shows the exact reason in a confirmation dialog
and lets you confirm **Archive** to discard the worktree anyway. On **Delete**,
there is no force-discard override—commit or archive first. Local workspace
folders (sessions started with **Work Locally**) are never removed.
