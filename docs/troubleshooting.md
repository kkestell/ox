# Troubleshoot Ox

Find the symptom you see and follow its fix. Most startup and harness errors
appear in the Ox window, in the session transcript, or in `oxd.log`.

## Read `oxd.log`

When `Ox.app` starts its bundled `oxd`, it appends `oxd`'s output to
`~/.local/state/ox/oxd.log` (or `$XDG_STATE_HOME/ox/oxd.log`):

```sh
tail -n 50 ~/.local/state/ox/oxd.log
```

When `Ox.app` cannot connect, its **Can’t Connect to oxd** notice displays the
last line written to `oxd.log`.

## `Ox.app` shows “Can’t Connect to oxd”

**Cause:** `oxd` refused to start, exited early, or another `oxd` already owns
the socket.

**Fix:** read the tail of [`oxd.log`](#read-oxdlog) and match the message:

| Log message                                                        | Cause and fix                                                                                                                                                                                      |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `another oxd is serving <path>`                                    | Another `oxd` is already running on the socket. Quit the existing menu bar `oxd` before starting another.                                                                                          |
| `ox-mcp not found beside oxd` / `ur not found beside oxd`          | The helper binaries are missing next to `oxd`. Reinstall with `make install-mac`.                                                                                                                  |
| `unknown field …` or trailing content                              | `~/.config/ox/config.json` has an unrecognized field or invalid JSON. Fix the file against [Configuration](configuration.md).                                                                      |
| `command must be a name on PATH or an absolute path`               | A harness `command` in `config.json` is a relative path. Use a bare executable name (such as `claude`) or an absolute path.                                                                        |
| `read Claude's models: …`                                          | `claude` is missing from your login shell's `PATH`, not signed in, or timed out during startup. See [Claude fails at startup](#claude-fails-at-startup).                                           |
| `Claude does not offer model …` / `Claude takes no effort level …` | A Claude model or effort in `config.json` does not match what your installed `claude` CLI offers. Update `config.json` or upgrade Claude Code.                                                     |
| `iphone_port` bind or `pairing.json` error                         | Another process is already listening on `iphone_port`, or `~/.local/state/ox/pairing.json` is unreadable. Pick another port (`1024`–`65535`) or remove the corrupt pairing file and restart `oxd`. |

## Claude fails at startup

**Symptom:** `oxd` refuses to start with `read Claude's models: …` when
`"claude"` is configured in `config.json`.

**Cause:** `Ox.app` launches `oxd` through your login shell (`$SHELL -l -i -c`)
so it inherits your `PATH`. If `claude` is not installed, not on your login
shell's `PATH`, or not signed in to a Claude account, startup fails. Note that
Ox strips `ANTHROPIC_API_KEY` and other `ANTHROPIC_*` environment variables so
Claude uses your subscription login.

**Fix:**

1. Verify your login shell finds `claude`:

   ```sh
   "$SHELL" -l -i -c 'command -v claude'
   ```

2. Verify Claude Code is signed in by running `claude` in a terminal.
3. If you do not want Claude Code in Ox, remove `"claude"` from `harnesses` in
   `config.json` and point `defaults` and `titling` at `ur` or `pi`.

## Pi models are missing

**Symptom:** Pi or specific Pi models configured in `config.json` do not appear
in the model picker.

**Cause:** Pi is optional. At startup, `oxd` queries `pi --mode rpc` for
available models and thinking levels, and skips any model Pi does not report
(for example, when `pi` is not on your login shell's `PATH`, or when a
provider's login or API key is not configured in Pi).

**Fix:**

1. Check `oxd.log` for lines starting with `left out pi model …` to see the
   exact reason each model was skipped.
2. Confirm `"$SHELL" -l -i -c 'command -v pi'` finds `pi` and that the provider
   is logged in inside Pi.
3. Verify each Pi model ID in `config.json` uses Pi's `provider/model` format.
4. Quit `oxd` from the menu bar and reopen **Ox.app** so `oxd` re-checks Pi.

## Ur or Auto mode says no OpenRouter API key is set

**Symptom:** Starting an Ur session (or titling with Ur) reports `no OpenRouter
API key: set one in Ox's Settings`, or Auto mode asks for confirmation on shell
commands you expected the decision model to judge.

**Fix:**

1. Open **Ox → Settings** (**⌘,**) → **OpenRouter**.
2. Enter your OpenRouter API key (`sk-or-v1-…`) and choose **Save**.

In Auto mode, if no key is configured or OpenRouter's Decisions API times out
(10 seconds) or errors, Ox safely falls back to asking you on a permission card.

## iPhone cannot connect to Mac

**Symptom:** Ox on iPhone shows **Can’t Connect to Mac** or stays reconnecting.

**Fix:**

1. Verify `iphone_port` is set in `config.json` and `oxd` is running in your
   Mac's menu bar.
2. Check that macOS Firewall allows incoming connections to `oxd`.
3. If you left your local Wi-Fi network (for example, to connect over
   Tailscale), tap the **Connection** gear icon in the iPhone sidebar and enter
   your Mac's Tailscale hostname or IP address.
4. If you chose **Unpair All iPhones…** on your Mac, the iPhone receives `not
   paired` and stops retrying until you scan the new QR code in **Connection →
   Scan Code**.

## Worktree, archive, or delete errors

| Error message                                                                                                                  | Cause and fix                                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `repository has no commit`                                                                                                     | Git worktrees need at least one commit. Commit once or choose **Work Locally**.                                                                                                                                       |
| `path is inside a session's worktree`                                                                                          | Workspaces cannot be added inside an existing Ox worktree. Add the main repository folder instead.                                                                                                                    |
| `worktree has uncommitted changes` / `worktree has submodule commits that are not pushed` / `worktree HEAD is not on a branch` | Archiving or deleting would lose work. Commit and push/merge your changes first, or choose **Archive** anyway in the confirmation dialog to discard the worktree. **Delete** does not offer a force-discard override. |
| `session has child sessions`                                                                                                   | Delete the session's child sessions before deleting the parent.                                                                                                                                                       |
| `workspace has sessions`                                                                                                       | Delete all sessions in the workspace (including archived ones) before removing the workspace.                                                                                                                         |
| `session is busy`                                                                                                              | Another prompt or message is already queued for that session. Wait for it to be picked up or press **Stop** (**⌘.**).                                                                                                 |
| `change the model and effort in the session's settings`                                                                        | Claude Code sessions reject `/model` and `/effort` typed as prompts; use the composer's settings menu instead.                                                                                                        |

## `make install-mac` refuses to run

**Symptom:** `make install-mac` exits with `quit Ox and its menu bar oxd first`.

**Fix:** Quit **Ox.app**, then click the Ox ring icon in the macOS menu bar and
choose **Quit** (click **Quit** a second time if you need to force-stop stubborn
child processes). Then run `make install-mac` again.
