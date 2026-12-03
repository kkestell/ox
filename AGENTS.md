# Ox

Ox runs Claude Code and Ur (Ox's OpenRouter harness) sessions side by side.
`oxd` is the Go daemon that runs the sessions. Ox.app is the SwiftUI client for
Mac and iPhone, in `apple/`.

## Requirements

- macOS 26+ and Xcode
- Go (version in `go.mod`)
- Node.js, for `make dev`
- `claude` on `PATH`, for Claude sessions
- `OPENROUTER_API_KEY` in `.env` at the main checkout, for Ur sessions

## Install

```sh
make install              # builds Ox.app with oxd inside into /Applications
open /Applications/Ox.app
```

Quit the installed Ox.app and its menu bar `oxd` first.

## Build and run

```sh
make dev       # build oxd and Ox.app from this checkout and run them; state lives in .state/
make restart   # rebuild and restart whatever changed in a running make dev
make build     # Go binaries into bin/
make mac       # apple/build/Ox.app
make ios       # iPhone Simulator build
make iphone    # Release build installed on the paired iPhone (IPHONE=<udid> picks one)
```

`make dev` runs in the foreground until it is interrupted. Start it as a
background process, and load changes into it with `make restart`.

## Screenshots

```sh
scripts/hero.py mac                  # apple/build/hero/mac.png
scripts/hero.py ios <simulator-id>   # apple/build/hero/ios.png, in dark mode
```

Each app shows synthetic workspaces, nested sessions, and a transcript served
by a stand-in oxd.

## Test

```sh
make test      # lint, go test -race, dev runner tests
make live      # live tests against Claude Code (Haiku) and Ur (OpenRouter)
make mac-test  # Swift tests
apple/iOS/test.py <simulator-id>   # iPhone UI tests
make format    # gofmt
make docs      # format docs/ with dprint
```
