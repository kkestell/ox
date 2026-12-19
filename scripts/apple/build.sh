#!/bin/sh
# Builds Ox.app in apple/build. Given executables as arguments, among them oxd,
# it also builds the helper app Contents/Helpers/oxd.app, whose Contents/MacOS
# holds them, with oxd as its main executable.
set -eu
# Make each argument absolute before the cd below.
for executable; do
	set -- "$@" "$(cd "$(dirname "$executable")" && pwd)/$(basename "$executable")"
	shift
done
cd "$(dirname "$0")/../../apple"
swift build -c release --product Ox
bin="$(swift build -c release --product Ox --show-bin-path)/Ox"
app=build/Ox.app
helper="$app/Contents/Helpers/oxd.app"
# Ox.app and its helper are signed with the keychain's first Apple Development
# identity, or ad hoc without one. An identity keeps the app's designated
# requirement, and so its privacy permissions, the same across builds.
identity="$(security find-identity -v -p codesigning | awk '/"Apple Development: / { print $2; exit }')"
# A signature records when it was made, so the app is rebuilt only when what
# goes into it changed, and an unchanged build leaves its executable as it was.
stamp=build/Ox.app.inputs
inputs="$({
	shasum "$bin" Info.plist Ox.icns oxd-Info.plist "$@"
	find "$(dirname "$bin")"/*.bundle -type f -exec shasum {} + | sort
	echo "${identity:--}"
} | shasum)"
if [ -d "$app" ] && [ "$(cat "$stamp" 2>/dev/null)" = "$inputs" ]; then
	echo "$app"
	exit 0
fi
rm -rf "$app" "$stamp"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$bin" "$app/Contents/MacOS/Ox"
# Packages' resource bundles, such as the tree-sitter grammars' queries.
cp -R "$(dirname "$bin")"/*.bundle "$app/Contents/Resources/"
cp Info.plist "$app/Contents/Info.plist"
cp Ox.icns "$app/Contents/Resources/Ox.icns"
if [ $# -gt 0 ]; then
	mkdir -p "$helper/Contents/MacOS"
	cp "$@" "$helper/Contents/MacOS/"
	cp oxd-Info.plist "$helper/Contents/Info.plist"
fi
# Nested code is signed inside out: the helper's executables, the helper, then
# Ox.app.
for executable; do
	codesign --force --sign "${identity:--}" "$helper/Contents/MacOS/$(basename "$executable")"
done
[ $# -eq 0 ] || codesign --force --sign "${identity:--}" "$helper"
codesign --force --sign "${identity:--}" "$app"
echo "$inputs" > "$stamp"
echo "$app"
