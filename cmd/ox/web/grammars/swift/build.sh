#!/bin/sh
# Swift's npm package has no Wasm. Use the grammar pinned in Package.resolved.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git clone https://github.com/alex-pinkus/tree-sitter-swift "$work"
cd "$work"
git checkout 82bb3a533e0801fd2bbaa11dc49676e10bf41948
# The Wasm loader has no libc stderr or exit. An allocation failure traps.
python3 - <<'PY'
p = 'src/scanner.c'
s = open(p).read().replace('fprintf(stderr, "tree-sitter-swift: out of memory allocating scanner state\\n");\n        exit(1);', '__builtin_trap();')
open(p, 'w').write(s)
PY
npx --yes tree-sitter-cli@0.27.2 build --wasm
cp tree-sitter-swift.wasm LICENSE queries/highlights.scm "$here/"
