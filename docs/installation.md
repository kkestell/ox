---
covers: >-
  What Ox needs on the Mac, installing it with `make install`, saving the
  OpenRouter key, opening Ox on the Mac and from other devices, pairing native
  clients, stopping and restarting Ox, and updating to a newer checkout.
does_not_belong:
  - >-
    Each harness's own requirements and differences, which
    docs/harness-support.md covers.
  - >-
    Fixing a failed install or startup, which docs/troubleshooting.md covers.
  - >-
    `config.json` fields, which docs/configuration.md covers, and file
    locations, which docs/storage.md covers.
  - >-
    Building Ox for development and the other make targets, which
    CONTRIBUTING.md covers.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# Install Ox

Build Ox from a checkout, install it as two background services on your Mac, and
open it in your browser.

## Requirements

- **A Mac.** `make install` runs Ox under `launchd` and stores the OpenRouter
  key in the macOS Keychain.
- **Xcode**, for `git`, `python3`, `codesign`, the C compiler Go uses for the
  Keychain, and the Accounts settings that create a code-signing certificate.
- **Go 1.27.1 or later**, as `go.mod` names.
- **Node.js 26 and npm**, to build the web client.
- **An `Apple Development` code-signing identity** in your login Keychain, or
  another identity named by `OX_SIGNING_IDENTITY`; see
  [Code signing](#code-signing).
- **A configured harness.** The built-in configuration requires Claude Code. See
  [Harness requirements](harness-support.md#requirements) for setup or
  [configure Ox without Claude](configuration.md#run-without-claude-code) before
  installing.

## Code signing

`make install` signs each binary with a code-signing identity, so macOS
recognizes the new build as the same program. The Keychain access you grant
`oxd` then carries over to every later install.

List the identities in your Keychain:

```sh
security find-identity -v -p codesigning
```

An `Apple Development: …` line is the identity `make install` uses by default.
To create one, open **Xcode → Settings → Accounts**, sign in with your Apple
Account, choose **Manage Certificates…**, and add an **Apple Development**
certificate.

To sign with another identity, set `OX_SIGNING_IDENTITY` to its name or SHA-1
hash when you install:

```sh
OX_SIGNING_IDENTITY="Developer ID Application: Sam Lee" make install
```

Use the same identity for every install.

## Install

Clone the stable `main` branch of Ox and install it:

```sh
git clone --branch main https://github.com/kkestell/ox.git
cd ox
make install
```

`make install` builds the web client and the `ox`, `oxd`, and `ox-mcp` binaries,
signs them, copies them into Ox's data directory, and loads two launch agents:

- `oxd` runs your sessions and shows the Ox ring in the menu bar.
- `ox` serves the web client at `http://localhost:7988`.

On first install it prints `started org.kestell.ox` and `started
org.kestell.oxd`. These lines confirm registration with `launchd`, not a
successful startup. If Ox does not open,
[check the logs](troubleshooting.md#read-the-logs). Both agents run through your
login shell, so `oxd` and the harnesses it starts see your `PATH` and
environment. Both start again at each login.

If there is no configuration file, Ox writes the built-in configuration.
[Configuration](configuration.md) describes each field, and
[Files and storage](storage.md#ox-files) lists where the binaries, launch
agents, configuration, and logs live.

## Open Ox

Choose the Ox ring in the menu bar, then **Show Ox**. Ox opens in your default
browser. You can also open `http://localhost:7988` yourself; `web_address` in
the [configuration](configuration.md#fields) changes the address.

The sidebar is empty until you add a workspace.
[Your first session](getting-started.md) walks through one.

## Reach Ox from another device

By default, `ox` serves the web client on this Mac alone. To use a browser on
your phone or another computer, serve Ox on your
[Tailscale](https://tailscale.com) network too. **Anyone who can reach that
address and port can use your sessions and start commands on your Mac.** There
is no browser sign-in or pairing. Restrict access on the tailnet to devices you
trust before enabling it:

1. Connect the Mac and the other device to the same tailnet, and find the Mac's
   Tailscale address with `tailscale ip -4`.
2. Set [`tailscale_ip`](configuration.md#fields) to that address and
   `tailscale_port` to a free port, such as `7988`, in the
   [configuration file](storage.md#ox-files).
3. With Tailscale connected, choose **Quit** from the Ox menu bar icon, then run
   `make run` from the Ox checkout.
4. On the other device, open `http://<tailscale_ip>:<tailscale_port>`, such as
   `http://100.101.102.103:7988`. Use the address, not the Mac's Tailscale name.
   If only the Mac can open Ox,
   [check the Tailscale connection](troubleshooting.md#another-device-cannot-reach-ox-over-tailscale).

On a phone, add the page to the Home Screen to open Ox like an app. The phone
layout is in the [interface reference](interface.md#on-a-phone).

## Pair a native client

Ox ships a web client. Pairing is for compatible native clients that connect
directly to `oxd`, not for the browser or Home Screen app. If you use such a
client on a device that can reach your Mac:

1. Set [`remote_port`](configuration.md#fields) to a free port in `config.json`
   and [restart Ox](#stop-and-start-ox). Without it, Settings shows **Pairing is
   off**.
2. On the Mac, choose **Show Ox** in the menu bar to open the local page. Choose
   **Settings**, the gear at the top of the sidebar. **Pairing** shows a QR code
   and the Mac's `.local` address and port. The code is not available from a
   browser on another device.
3. Scan the code with the native client. Keep it private: anyone who scans it
   can use Ox on this Mac.

To revoke access, choose **Unpair All Devices…**, then **Unpair**. All paired
clients disconnect and must scan the new code to reconnect. This does not change
who can reach the web client.

## Save the OpenRouter key

Auto mode uses an optional OpenRouter key to judge shell commands. Before saving
one, check
[what Ox sends to OpenRouter](permissions.md#how-auto-checks-shell-commands). Ox
reads the key from your login Keychain, where Settings saves it. Pi uses its own
[provider credentials](harness-support.md#requirements), even for OpenRouter.

1. Choose **Settings** (the gear at the top of the sidebar).
2. Under **OpenRouter**, paste your key into **API Key** (`sk-or-v1-…`).
3. Choose **Save**.

The field is replaced by a masked key and a **Remove** button. Choose **Done**
to close Settings.

Without a key, Auto mode asks you to approve any shell command it would send to
the decision model; see [Permissions](permissions.md).

## Stop and start Ox

To stop Ox, choose the Ox ring in the menu bar, then **Quit**. See
[Quit](lifecycle.md#quit) for what stops and what survives.

Ox stays stopped until your next login, or until you start it from the checkout:

```sh
make run
```

`make run` starts whichever of `ox` and `oxd` is not running, and prints
`running org.kestell.ox` and `running org.kestell.oxd`.

## Update Ox

Wait until no session is working, then pull the newer code and install it:

```sh
git pull
make install
```

`make install` replaces the binaries and restarts `ox` and `oxd`, printing
`restarted` for each agent. Reload the page in your browser.

## Next steps

- [Your first session](getting-started.md) — explore a project read-only.
- [Harness differences](harness-support.md) — what each harness needs and
  offers.
- [Troubleshoot Ox](troubleshooting.md) — fix install, startup, and connection
  problems.
