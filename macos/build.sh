#!/bin/sh
# Builds Ox.app in macos/build with the Command Line Tools' Swift.
set -eu
cd "$(dirname "$0")"
swift build -c release --product Ox
app=build/Ox.app
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$(swift build -c release --product Ox --show-bin-path)/Ox" "$app/Contents/MacOS/Ox"
cp Info.plist "$app/Contents/Info.plist"
cp Ox.icns "$app/Contents/Resources/Ox.icns"
codesign --force --sign - "$app"
echo "$app"
