#!/bin/sh
# Runs OxKit's tests with the Command Line Tools' Swift. swift-testing ships
# with the Command Line Tools in a directory swift test does not search.
set -eu
cd "$(dirname "$0")"
D=/Library/Developer/CommandLineTools/Library/Developer
swift test \
	-Xswiftc -F -Xswiftc "$D/Frameworks" \
	-Xlinker -F -Xlinker "$D/Frameworks" \
	-Xlinker -rpath -Xlinker "$D/Frameworks" \
	-Xlinker -rpath -Xlinker "$D/usr/lib" \
	"$@"
