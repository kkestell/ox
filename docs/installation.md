# Install Ox

Build and install Ox on your Mac, connect your coding harnesses, and optionally
install the companion iPhone app.

## Requirements

- **macOS 26.0 or later** (and **iOS 26.0 or later** for the iPhone app).
- **Xcode** (Swift 6.2) and **Go 1.27** to build from source.
- **Git** for worktrees and file-change tracking.
- At least one configured [harness](harness-support.md#requirements):
  - **Claude Code** (`claude` on your `PATH`, signed in to your Claude account).
  - **Ur** (bundled inside `Ox.app`; requires an OpenRouter API key).
  - **Pi** (`pi` on your `PATH`, with your provider logins configured in Pi).

## Install on Mac

1. Quit any running `/Applications/Ox.app` and its menu bar `oxd` first.
2. From the repository root, build and install the release bundle:

   ```sh
   make install-mac
   ```

   This builds `Ox.app` with `oxd`, `ox-mcp`, and `ur` bundled inside its helper
   app (`Ox.app/Contents/Helpers/oxd.app`), verifies that the app opens while
   its `oxd` runs, and copies it to `/Applications/Ox.app`.
3. Open **Ox** from `/Applications`.

When `Ox.app` opens without a running daemon, it starts its bundled `oxd`
through your login shell so `oxd` inherits your `PATH`. Once `oxd` is listening,
the Ox ring icon appears in the macOS menu bar.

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
