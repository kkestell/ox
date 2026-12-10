---
covers: >-
  Reading Ox's logs, and fixing install, startup, harness, and connection
  errors.
does_not_belong:
  - >-
    The install steps themselves, which docs/installation.md covers.
  - >-
    The full list of configuration checks, which docs/configuration.md covers.
  - >-
    Where every file lives, which docs/storage.md covers.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# Troubleshoot Ox

Find the symptom you see and follow its fix. Most problems leave a message in
the browser, in a session's transcript, or in a log.

## Read the logs

`oxd` and `ox` each append their output to a log in Ox's state directory:

```sh
tail -n 50 ~/.local/state/ox/oxd.log
tail -n 50 ~/.local/state/ox/ox.log
```

With `XDG_STATE_HOME` set, the logs are in `$XDG_STATE_HOME/ox/`; see
[Files and storage](storage.md#ox-files). When `oxd` refuses to start, the last
line of `oxd.log` names the reason. `launchd` starts a failed `oxd` or `ox`
again, so once the cause is fixed, it starts on its own.

## `make install` stops at `codesign`

**Symptom:** `make install` ends with an error from `codesign`, such as `Apple
Development: no identity found`.

**Cause:** your login Keychain has no code-signing identity with that name.

**Fix:** create an `Apple Development` certificate, or name another identity
with `OX_SIGNING_IDENTITY`, as [Code signing](installation.md#code-signing)
describes. Then run `make install` again.

## The browser cannot open Ox

**Symptom:** the browser cannot connect to `http://localhost:7988`, and the Ox
ring is missing from the menu bar.

**Cause:** Ox is stopped, after **Quit** in the menu bar, or `ox` or `oxd` fails
at startup.

**Fix:**

1. Start Ox from your checkout:

   ```sh
   make run
   ```

2. If the browser still cannot connect, read both [logs](#read-the-logs). An
   `ox.log` line ending in `bind: address already in use` means another program
   is serving that port. Stop it, or set `web_address` in the
   [configuration](configuration.md#fields) to a free port.

## Ox shows “Can’t Connect to oxd”

**Symptom:** the page opens, but shows **Can’t Connect to oxd** with a
**Reload** button.

**Cause:** `ox` serves the page, but `oxd` is not running.

**Fix:** read the end of `oxd.log` and match it below. A line about the
configuration starts with the path of `config.json`, followed by the text shown.
Once `oxd` runs, choose **Reload**.

| `oxd.log` line                                                      | Fix                                                                                                                                                       |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `another oxd is serving <socket>`                                   | Another `oxd` already runs, such as one from a development checkout. Stop it.                                                                             |
| `ox-mcp not found beside oxd` or `ur not found beside oxd`          | Run `make install` again.                                                                                                                                 |
| `model "…": read Claude's models: …`                                | `oxd` cannot run Claude; see [Claude Code stops Ox from starting](#claude-code-stops-ox-from-starting).                                                   |
| `Claude does not offer model …` or `Claude takes no effort level …` | Your installed Claude Code does not offer a configured model or effort. Update Claude Code, or change the model in `config.json`.                         |
| `open the pairing: …` or a `listen tcp` error                       | Another program uses `remote_port`: choose another port in `config.json`. Or `oxd` cannot read the pairing file the message names: check its permissions. |
| Any other line about the configuration                              | Fix `config.json` against [Configuration](configuration.md#startup-checks).                                                                               |

## Ox shows “Reconnecting to oxd…” or “Lost connection to oxd”

**Symptom:** the sidebar shows **Reconnecting to oxd…**, or after half a minute
**Lost connection to oxd** with a **Reload** button.

**Cause:** the page lost its link to `ox` or `oxd`, as a restart by `make
install` or **Quit** does. The page retries on its own for 30 seconds.

**Fix:** wait for the notice to clear. After **Lost connection to oxd**, make
sure Ox runs, starting it with `make run` if needed, then choose **Reload**.

## Claude Code stops Ox from starting

**Symptom:** `oxd.log` ends with `read Claude's models: …`.

**Cause:** `oxd` reads Claude's model list at startup and refuses to start
without it. `claude` is not on your login shell's `PATH`, is not signed in, or
did not answer in time.

**Fix:**

1. Check that your login shell finds `claude`:

   ```sh
   "$SHELL" -l -i -c 'command -v claude'
   ```

2. Run `claude` in a terminal and make sure it is signed in.
3. To run Ox without Claude Code, remove `claude` from `harnesses` in
   `config.json`, and point `defaults` at a model of another harness; see
   [Configuration](configuration.md).

## Pi models are missing from the model picker

**Symptom:** the model picker lists fewer Pi models than `config.json`, or none.

**Cause:** at startup, `oxd` asks Pi which models and thinking levels it offers,
and leaves out each configured model Pi does not list. Pi lists only models
whose provider it can reach.

**Fix:**

1. Find the reason for each model in `oxd.log`, on lines starting with `left out
   pi model`.
2. Check that your login shell finds `pi`:

   ```sh
   "$SHELL" -l -i -c 'command -v pi'
   ```

3. Log in to the model's provider in Pi, and check that each Pi model ID in
   `config.json` is Pi's `provider/model`.
4. Restart Ox so `oxd` asks Pi again: choose **Quit** in the menu bar, then run
   `make run`.

## Ur says no OpenRouter API key is set

**Symptom:** an Ur session's transcript shows `no OpenRouter API key: set one in
Ox's Settings`.

**Fix:** save your key in **Settings**, as
[Save the OpenRouter key](installation.md#save-the-openrouter-key) describes,
then send the prompt again.

## macOS asks whether `oxd` may use the OpenRouter key

**Symptom:** after an install, macOS asks for your Keychain password so `oxd`
can use the **Ox OpenRouter API key** item.

**Cause:** this build of `oxd` was signed with a different identity than the
build that saved the key, so macOS treats it as another program.

**Fix:** enter your password and choose **Always Allow**. Install with the same
identity each time, as [Code signing](installation.md#code-signing) describes,
and macOS does not ask again.
