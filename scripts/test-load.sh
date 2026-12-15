#!/bin/sh
set -eu

rounds=${1:-20}
case $rounds in
    *[!0-9]*|0*) echo 'usage: test-load.sh [positive round count]' >&2; exit 2 ;;
esac
jobs=$((4 * $(getconf _NPROCESSORS_ONLN)))
logs=$(mktemp -d)

# Build once: concurrent Cargo invocations can replace binaries during a test.
cargo test --workspace --all-features --locked --no-run
cargo test --workspace --all-features --locked --no-run --message-format=json > "$logs/build"
grep '"profile":{[^}]*"test":true' "$logs/build" |
    sed -n 's/.*"manifest_path":"\([^"]*\)\/Cargo.toml".*"executable":"\([^"]*\)".*/\1	\2/p' > "$logs/tests"
if [ ! -s "$logs/tests" ]; then
    echo "no test executables found; see $logs/build" >&2
    exit 1
fi

suite() {
    status=0
    while IFS='	' read -r dir exe; do
        (cd "$dir" && "$exe") || status=1
    done < "$logs/tests"
    return "$status"
}

busy=
trap 'if [ -n "$busy" ]; then kill $busy 2>/dev/null || :; fi' EXIT
trap 'exit 1' INT TERM
i=0
while [ "$i" -lt "$jobs" ]; do
    while :; do :; done &
    busy="$busy $!"
    i=$((i + 1))
done

total=0
round=1
while [ "$round" -le "$rounds" ]; do
    suites=
    i=0
    while [ "$i" -lt "$jobs" ]; do
        suite > "$logs/$round-$i.log" 2>&1 &
        suites="$suites $!"
        i=$((i + 1))
    done
    failed=0
    for pid in $suites; do
        wait "$pid" || failed=$((failed + 1))
    done
    echo "round $round: $failed of $jobs suites failed"
    total=$((total + failed))
    round=$((round + 1))
done

if [ "$total" -gt 0 ]; then
    awk '/^test .* \.\.\. FAILED$/ {print $2}' "$logs"/*.log | sort | uniq -c
    echo "logs: $logs"
    exit 1
fi
rm -rf "$logs"
