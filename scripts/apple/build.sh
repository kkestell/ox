#!/bin/sh
# Builds Ur.app in apple/build and prints its path.
set -eu
cd "$(dirname "$0")/../../apple"
swift build -c release --product Ur
bin="$(swift build -c release --product Ur --show-bin-path)/Ur"
app=build/Ur.app
# Ur.app is signed with the keychain's first Apple Development identity, or ad hoc without one. An
# identity keeps the app's designated requirement, and so its privacy permissions, the same across
# builds.
identity="$(security find-identity -v -p codesigning | awk '/"Apple Development: / { print $2; exit }')"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$bin" "$app/Contents/MacOS/Ur"
# Packages' resource bundles, such as the tree-sitter grammars' queries.
cp -R "$(dirname "$bin")"/*.bundle "$app/Contents/Resources/"
cp Info.plist "$app/Contents/Info.plist"
cp Ur.icns "$app/Contents/Resources/Ur.icns"
codesign --force --sign "${identity:--}" "$app"
echo "apple/$app"
