#!/bin/sh
# Builds Ox.app in apple/build, copying each executable given as an argument
# into Contents/MacOS beside Ox.
set -eu
# Make each argument absolute before the cd below.
for executable; do
	set -- "$@" "$(cd "$(dirname "$executable")" && pwd)/$(basename "$executable")"
	shift
done
cd "$(dirname "$0")"
swift build -c release --product Ox
bin="$(swift build -c release --product Ox --show-bin-path)/Ox"
# macOS draws an app built against an SDK before 26 in the macOS 15 style.
# SwiftPM records the deployment target from Package.swift as the SDK.
sdk=$(vtool -show-build "$bin" | awk '$1 == "sdk" { print $2 }')
if [ "${sdk%%.*}" -lt 26 ]; then
	echo "build.sh: Ox is built against SDK $sdk, not 26 or later; check platforms in Package.swift" >&2
	exit 1
fi
app=build/Ox.app
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$bin" "$app/Contents/MacOS/Ox"
cp Info.plist "$app/Contents/Info.plist"
cp Ox.icns "$app/Contents/Resources/Ox.icns"
[ $# -eq 0 ] || cp "$@" "$app/Contents/MacOS/"
codesign --force --sign - "$app"
echo "$app"
