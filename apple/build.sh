#!/bin/sh
# Builds Ox.app in apple/build with the Command Line Tools' Swift, copying
# each executable given as an argument into Contents/MacOS beside Ox.
set -eu
# Make each argument absolute before the cd below.
for executable; do
	set -- "$@" "$(cd "$(dirname "$executable")" && pwd)/$(basename "$executable")"
	shift
done
cd "$(dirname "$0")"
swift build -c release --product Ox
app=build/Ox.app
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$(swift build -c release --product Ox --show-bin-path)/Ox" "$app/Contents/MacOS/Ox"
cp Info.plist "$app/Contents/Info.plist"
cp Ox.icns "$app/Contents/Resources/Ox.icns"
[ $# -eq 0 ] || cp "$@" "$app/Contents/MacOS/"
codesign --force --sign - "$app"
echo "$app"
