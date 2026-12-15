#!/bin/sh
# Run ignored tests by exact name, one at a time. Cargo succeeds when a name
# matches nothing, so find every test before running any.
set -eu

if [ $# -lt 2 ]; then
    echo "usage: test-named.sh '<cargo test options>' <test>..." >&2
    exit 2
fi
options=$1 # unquoted below: several words
shift

found=$(cargo test $options --locked -- --ignored --list)
for name; do
    if ! printf '%s\n' "$found" | grep -Fqx "$name: test"; then
        echo "no ignored test named $name in: cargo test $options" >&2
        exit 1
    fi
done
# Stop on the first failure; it may have failed to restore the installed app.
for name; do
    cargo test $options --locked -- --ignored --exact --nocapture "$name"
done
