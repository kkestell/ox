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
app=build/Ox.app
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$bin" "$app/Contents/MacOS/Ox"
# Packages' resource bundles, such as the tree-sitter grammars' queries.
cp -R "$(dirname "$bin")"/*.bundle "$app/Contents/Resources/"
cp Info.plist "$app/Contents/Info.plist"
cp Ox.icns "$app/Contents/Resources/Ox.icns"
[ $# -eq 0 ] || cp "$@" "$app/Contents/MacOS/"
# Ox.app and its executables are signed with the keychain's first Apple
# Development identity, or ad hoc without one. An identity keeps the app's
# designated requirement, and so its privacy permissions, the same across
# builds.
identity="$(security find-identity -v -p codesigning | awk '/"Apple Development: / { print $2; exit }')"
for executable; do
	codesign --force --sign "${identity:--}" "$app/Contents/MacOS/$(basename "$executable")"
done
codesign --force --sign "${identity:--}" "$app"
echo "$app"
