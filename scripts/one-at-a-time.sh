#!/bin/sh
# Runs a command while holding a lock every checkout on this machine shares,
# so test suites started from several worktrees run one after another. Where
# lockf is missing, as on Linux CI, the command runs without the lock.
if command -v lockf >/dev/null 2>&1; then
	dir="${XDG_STATE_HOME:-$HOME/.local/state}/ox"
	mkdir -p "$dir"
	exec lockf -k "$dir/test.lock" "$@"
fi
exec "$@"
