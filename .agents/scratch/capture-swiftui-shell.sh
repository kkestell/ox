#!/bin/bash
# Capture the installed SwiftUI apps on the shell demo. The iPhone simulator must be booted.
set +x
set -euo pipefail
scratch=$(cd "$(dirname "$0")" && pwd)
cd "$scratch/../.."
session=${1:-eBJKxVWDjmi}
udid=${OX_NATIVE_UDID:-2948A122-7B9B-454F-8F2B-95759404ADB0}
shots=$scratch/swiftui-screens
mkdir -p "$shots"

# Do not let launch diagnostics or shell tracing expose the pairing code.
ios_pid=$(python3 - "$udid" "$session" <<'PY'
import json, os, socket, subprocess, sys

with socket.socket(socket.AF_UNIX) as sock:
    sock.settimeout(5)
    sock.connect(os.path.expanduser('~/.local/state/ox/oxd.sock'))
    sock.sendall(b'{"jsonrpc":"2.0","id":1,"method":"remote/pairing","params":{}}\n')
    reply = json.loads(sock.makefile('rb').readline())
code = reply.get('result', {}).get('code')
if not code:
    sys.exit('oxd did not return a pairing code; check remote_port')
try:
    launch = subprocess.run(
        ['xcrun', 'simctl', 'launch', '--terminate-running-process', sys.argv[1],
         'com.kkestell.ox', '-pairing', code, '-select', sys.argv[2]],
        capture_output=True, text=True, timeout=20)
except subprocess.TimeoutExpired:
    sys.exit('iPhone Ox launch timed out')
pid = launch.stdout.strip().removeprefix('com.kkestell.ox: ')
if launch.returncode or not pid.isdigit():
    sys.exit('iPhone Ox launch failed; check the simulator and installed app')
print(pid)
PY
)

pkill -f '[a]pple/build/Ox.app/Contents/MacOS/Ox' || true
open "$PWD/apple/build/Ox.app" --args -select "$session"
mac_pid=$(timeout 20 osascript -l JavaScript "$scratch/swiftui-shell-ax.js")
window=$(swift "$scratch/swiftui-window-id.swift" "$mac_pid")
[ -n "$window" ] || { echo 'Mac Ox window not found' >&2; exit 1; }
screencapture -x -o -l"$window" "$shots/mac-shell.png"

timeout 15 sh -c 'until lsof -nP -a -p "$1" -iTCP -sTCP:ESTABLISHED >/dev/null; do sleep .2; done' sh "$ios_pid"
xcrun simctl io "$udid" screenshot "$shots/ios-shell.png"
printf '%s\n' "$shots/mac-shell.png" "$shots/ios-shell.png"
