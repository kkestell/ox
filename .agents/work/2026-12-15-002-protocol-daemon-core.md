# Protocol and daemon core

## Plan

`.agents/plans/2026-12-15-002-protocol-daemon-core.md`

## Summary

Task 3's seven gate cases pass against real daemon processes in temporary directories. Registration and the live install test use the versioned handshake. No login item was touched.

## Departures from the plan

- A valid hello can fill a line and leave no room for the client-list response. Before welcoming a client, `urd` checks that the list still fits with the longest request ID. It refuses that connection rather than breaking lists for everyone.
- The accept thread keeps the lock so it cannot outlive the lock while main returns on a signal.
- Checked the protocol and daemon separately until both callers of the removed handshake had migrated, then ran the workspace checks.

## Decisions

- Reject positional JSON arrays (Serde accepts them as structs) and map truncated JSON to `InvalidData`, not transport EOF.
- Bound and escape client diagnostics. A raw socket probe reproduced an oversized refusal and a log entry split by a newline in a request type. Both cases now have integration coverage.

## Checks run

- `cargo build --workspace` — passed.
- `make lint` — passed, including Linux Clippy for `ur-protocol`, `ur-hold` and `urd`.
- `make test` — 38 passed including doctests, one live install test ignored. The daemon's eight integration tests and its lock unit test passed.

## Manual verification

Run this in a subshell from the workspace root:

```sh
(
set -eu
make bundle SIGN_IDENTITY=-
d=$(mktemp -d /tmp/ur-XXXXXX)
export UR_STATE_DIR="$d/state" UR_DATA_DIR="$d/data"
target/bundle/Ur.app/Contents/MacOS/urd & pid=$!
trap 'if [ -n "$pid" ]; then kill "$pid" 2>/dev/null || true; fi; rm -rf "$d"' EXIT
sleep .5
wc -l "$d"/state/spike/{standin,control}/lines
sleep .4
wc -l "$d"/state/spike/{standin,control}/lines
kill -TERM "$pid"; wait "$pid"; echo "exit: $?"; pid=''
grep -E 'serving|stopping on signal 15' "$d/state/urd.log"
)
```

The ad hoc signature verified. Both files grew from two lines to six. `urd` logged both events and exited with status 0. Removing the temporary directory ends both stand-ins.

## Follow-up work

- The author runs `make test-spike` for live registration and replacement. Neither it nor `make install` ran here.
