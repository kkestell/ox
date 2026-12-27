#!/bin/sh
# Signs what the arguments to codesign name, with the keychain's first Apple Development identity, or
# ad hoc without one. An identity keeps a program's designated requirement, and so its privacy
# permissions, the same across builds.
set -eu
identity="$(security find-identity -v -p codesigning | awk '/"Apple Development: / { print $2; exit }')"
codesign --force --sign "${identity:--}" "$@"
