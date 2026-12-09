# Install Ox

Build Ox on your Mac, connect your coding harnesses, and open the browser
client.

## Requirements

- **macOS**, the macOS command-line developer tools, **Go 1.27.1** or later, and
  **Node.js 26** with npm to build from source.
- **Git** for worktrees and file-change tracking.
- At least one configured [harness](harness-support.md#requirements):
  - **Claude Code** (`claude` on your `PATH`, signed in to your Claude account).
  - **Ur** (built alongside `oxd`; requires an OpenRouter API key).
  - **Pi** (`pi` on your `PATH`, with your provider logins configured in Pi).

## Install on Mac

1. Stop any existing `oxd` before starting another on its socket.
2. From the repository root, build the web client and binaries:

   ```sh
   make build-go
   ```

   Keep `ox`, `oxd`, `ox-mcp`, and `ur` together in `bin/`.
3. Start `bin/oxd` in a terminal with your harnesses on `PATH`.
4. In another terminal start `bin/ox`. Open the URL it prints (by default,
   `http://localhost:8080`) in your browser.

On first launch, if `~/.config/ox/config.json` does not exist, `oxd` creates it
with the built-in catalog of Claude Code, Ur, and Pi models. See
[Configuration](configuration.md) to customize models, defaults, or
`iphone_port`.

## Set up OpenRouter (for Ur and Auto mode)

Ur sessions, the default session titler, and
[Auto mode's](permissions.md#how-auto-mode-checks-shell-commands) shell decision
model use OpenRouter.

1. Open **Ox → Settings** (**⌘,**) and choose the **OpenRouter** tab.
2. Paste your OpenRouter API key (`sk-or-v1-…`) and choose **Save**.

Ox stores the key in your macOS login Keychain and passes it only to `ur` and
Auto's decision model; harness subprocesses and shell commands do not inherit it
in their environment.

## Install bundled skills (optional)

Ox ships five orchestration skills (`handoff`, `pipeline`, `research`, `review`,
and `sweep`) for Claude Code sessions. Link them into your skills directory:

```sh
mkdir -p "${XDG_CONFIG_HOME:-$HOME/.config}/ox/skills"
ln -s "$PWD"/skills/* "${XDG_CONFIG_HOME:-$HOME/.config}/ox/skills/"
```

See [Skills](usage.md#use-skills) and
[Bundled skills](teamwork.md#bundled-skills).

## Install on iPhone (optional)

1. Connect your iPhone to your Mac (paired in Xcode / `devicectl`).
2. Build and install the Release app onto the phone:

   ```sh
   make install-iphone
   ```

   If more than one iPhone is connected, pass its UDID: `make install-iphone
   IPHONE=<udid>`.
3. Follow [Use Ox on iPhone](iphone.md) to enable `iphone_port` and scan the
   pairing QR code.

## Next steps

- [Your first session](getting-started.md) — explore a project read-only.
- [Configuration](configuration.md) — customize harnesses, models, and defaults.
- [Troubleshoot Ox](troubleshooting.md) — resolve startup or harness errors.
