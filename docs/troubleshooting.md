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

`ox.log` records each load of the page and each page's event stream: the address
it came from, its connection ID, and how long it lasted and why it closed. A
request the relay cannot deliver names its connection.

The page logs its side to the browser console, in lines that start with `ox:`:
each load and how it happened, each change of visibility, and each stream it
opens, connects, or drops, with the reason. To read them from an iPhone, enable
**Web Inspector** under Settings → Apps → Safari → Advanced, connect the phone
to the Mac, and choose the page under Safari's **Develop** menu on the Mac.

## `make install` stops at `codesign`

**Symptom:** `codesign` reports `Apple Development: no identity found`, or names
another identity followed by `no identity found`.

**Check:** run `security find-identity -v -p codesigning` and look for the
identity in the error. If it is not listed, `codesign` cannot use it.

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
   [configuration](configuration.md#fields) to a free port. If `ox.log` names an
   invalid setting in `config.json`, check it against the
   [startup checks](configuration.md#startup-checks).

## Ox shows “Can’t Connect to oxd”

**Symptom:** the page opens, but shows **Can’t Connect to oxd** with a
**Reload** button.

**Check:** the page loaded but its first connection failed. Check the
[logs](#read-the-logs) for an `ox.log` entry with `events from …: connect to
oxd:` at the time of the failure. That means `ox` could not reach the daemon. If
the Mac can open Ox and only the other device fails,
[check Tailscale](#another-device-cannot-reach-ox-over-tailscale).

**Fix:** if Ox is stopped, [start it](installation.md#stop-and-start-ox). For a
startup failure, match the latest `oxd.log` message below. If it names
`config.json`, look for the text after the path. Choose **Reload** when the
connection is available again; this first failure does not retry automatically.

| `oxd.log` line                                                      | Fix                                                                                                                                                       |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `another oxd is serving <socket>`                                   | Another daemon owns that socket. Use the running instance, or stop it before starting this one.                                                           |
| `ox-mcp not found beside oxd`                                       | Run `make install` again.                                                                                                                                 |
| `model "…": read Claude's models: …`                                | See [Claude Code stops Ox from starting](#claude-code-stops-ox-from-starting) to diagnose the failed model check.                                         |
| `Claude does not offer model …` or `Claude takes no effort level …` | Your installed Claude Code does not offer a configured model or effort. Update Claude Code, or change the model in `config.json`.                         |
| `open the pairing: …` or a `listen tcp` error                       | Another program uses `remote_port`: choose another port in `config.json`. Or `oxd` cannot read the pairing file the message names: check its permissions. |
| `load database: titling harness "agy" cannot title sessions`        | Choose a configured Claude Code or Pi model for `titling` in `config.json`.                                                                               |
| Any other line about the configuration                              | Fix `config.json` against [Configuration](configuration.md#startup-checks).                                                                               |

## Another device cannot reach Ox over Tailscale

**Symptom:** Ox opens on the Mac, but another device cannot connect to the Mac's
Tailscale address.

**Check:** Look in [the latest `ox.log` entries](#read-the-logs) for `serving
the local address alone until ox restarts`. This means Ox could not use the
Tailscale address at startup. The same line gives the reason.

**Fix:** If Tailscale was disconnected, connect it on the Mac. If the port was
in use, choose a free `tailscale_port`. Check the
[address and port](installation.md#reach-ox-from-another-device), then restart
Ox with Tailscale connected.

## Ox shows “Connecting…”

**Symptom:** **Connecting…** floats under the header and does not clear.

**Check:** try opening Ox on the Mac. If that fails too, check
[both services](#the-browser-cannot-open-ox). If the Mac works, check the
[other device's connection](#another-device-cannot-reach-ox-over-tailscale).

**Fix:** leave the page open; it reconnects automatically once the link is back.
If the connection broke while sending, check the transcript and any queued
messages before sending again. Ox may have accepted the message even if the page
never received confirmation.

## Claude Code stops Ox from starting

**Symptom:** `oxd.log` contains `model "…": read Claude's models: …`.

**Check:** `oxd` could not read Claude's model list. The rest of the line can
identify a missing executable or a timeout. A successful model check does not
confirm that Claude is signed in.

**Fix:**

1. Check that your login shell finds `claude`:

   ```sh
   "$SHELL" -l -i -c 'command -v claude'
   ```

2. Run `claude` in a terminal and make sure it is signed in.
3. To run Ox without Claude Code, remove `claude` from `harnesses` and choose
   available models for `defaults` and `titling`. Use Pi for `titling`; see the
   [Pi-only example](configuration.md#run-without-claude-code).
4. Check the latest `oxd.log` entries. `launchd` restarts a failed service
   automatically. If the Ox ring is still missing, run `make run` from the
   checkout to start any stopped service.

## A harness could not resume the earlier conversation

**Symptom:** the transcript shows **could not resume the earlier conversation**
after `Claude`, `pi`, or `agy`.

**Cause:** the harness could not recover its saved conversation. It did not take
the prompt that triggered the notice. Ox still shows the earlier transcript, but
the next prompt starts fresh without that context.

**Fix:** if you want to continue, send the prompt again with any details you
need from the earlier transcript.

## Pi models are missing from the model picker

**Symptom:** the model picker lists fewer Pi models than `config.json`, or none.

**Cause:** at startup, `oxd` asks Pi which models and thinking levels it offers,
and leaves out a model if Pi does not list it or does not offer its configured
thinking levels. Pi lists models for providers with a login or key.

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

## Antigravity CLI models are missing from the model picker

**Symptom:** the model picker lists fewer Antigravity CLI models than
`config.json`, or none.

**Cause:** at startup, `oxd` leaves out a model if `agy models` does not list it
at every configured thinking level. A model that `agy models` lists on its own
takes no thinking levels, so configuring levels for it leaves it out, as does
configuring no levels for a model `agy models` lists only with them.

**Fix:**

1. Find the reason for each model in `oxd.log`, on lines starting with `left out
   agy model`.
2. Check that your login shell finds `agy`:

   ```sh
   "$SHELL" -l -i -c 'command -v agy'
   ```

3. Run `agy models` in Terminal. Sign in if asked. Compare the models and
   thinking levels it lists with your
   [`config.json`](configuration.md#harnesses).
4. Restart Ox so `oxd` asks again: choose **Quit** in the menu bar, then run
   `make run`.

## A saved session's harness is no longer available

**Symptom:** sending a prompt returns `harness "…" is no longer available`.

**Cause:** this version of Ox no longer supports the saved session's harness. Ox
can still display the transcript. Adding the name to `config.json` cannot
restore support.

**Fix:** start a new session with an available harness and copy over the context
you need from the saved transcript. If a supported harness is instead missing
from the picker, see [Pi](#pi-models-are-missing-from-the-model-picker) or
[Antigravity CLI](#antigravity-cli-models-are-missing-from-the-model-picker).

## macOS asks whether `oxd` may use the OpenRouter key

**Symptom:** after an install, macOS asks for your Keychain password so `oxd`
can use the **Ox OpenRouter API key** item.

**Check:** confirm you just installed or started the `oxd` you trust and that
the prompt names the expected item. A change of signing identity can make macOS
ask again. If you do not recognize the request, deny it.

**Fix:** for a trusted build, choose **Always Allow** to grant ongoing access.
Use the same [signing identity](installation.md#code-signing) on later installs.
