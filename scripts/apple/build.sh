#!/bin/sh
# Builds Ox.app in apple/build and prints its path.
set -eu
cd "$(dirname "$0")/../../apple"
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
../scripts/sign.sh "$app"
echo "apple/$app"
