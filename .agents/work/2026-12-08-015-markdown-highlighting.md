# Markdown fence highlighting

## Plan

`.agents/plans/2026-12-08-015-markdown-highlighting.md`

## Summary

The transcript highlights all 17 required language labels using Highlight.js
core and GitHub's theme colors. The preview reuses the highlighted result of
an unchanged fence even when its enclosing block must be rendered again. The
finished-row cache and plain-text handling of inline images remain intact.

## Checks run

- `cd cmd/ox/web && npm run lint && npm run build` — passed.
- `cd cmd/ox/web && npx vitest run` — 72 passed. Corrected the test's expected
  text for a fence whose last line has not received its newline yet.
- `cd cmd/ox/web && npx playwright install --only-shell chromium webkit && npx playwright test`
  — 72 passed, 10 skipped across desktop and phone; no reruns.
- `dprint fmt docs/dev/architecture.md` — formatted the changed paragraph.
- Regression proof: bypassing the preview cache caused the streaming test to
  fail when the closed nested fence was highlighted twice. Returning plain
  code from `highlightCode` caused all 17 language cases and the escaping
  case to fail. Restored the implementation after both checks.

## Manual verification

Captured a small TypeScript and TOML example with inline image alt text using
Chromium (1440×900) and WebKit (402×778), in light and dark. To reproduce from
the repository root, after building the web client:

```sh
mkdir -p .state/markdown-highlighting
python3 - <<'PY'
import sys, tempfile, subprocess
from pathlib import Path
sys.path.insert(0, 'scripts')
from compare import capture_web, load_scene, ROOT
scene = load_scene(ROOT / 'docs/screenshots/parity-code.json')
scene['histories'][scene['select']] = [
    {'type': 'prompt', 'text': 'Show a typed example. ![Diagram](photo.png)'},
    {'type': 'text', 'text': 'A simple greeting:\n\n```typescript\n// Keep the name.\nfunction greet(name: string) {\n  return "Hello, " + name;\n}\n```\n\n```toml\n[server]\nport = 8080\n```'},
    {'type': 'done'},
]
out = ROOT / '.state/markdown-highlighting'
with tempfile.TemporaryDirectory(prefix='ox-highlight.', dir='/tmp') as tmp:
    state = Path(tmp)
    ox = state / 'ox'
    subprocess.run(['go', 'build', '-o', str(ox), './cmd/ox'], cwd=ROOT, check=True)
    for platform in ('desktop', 'phone'):
        capture_web(state, ox, scene, platform, lambda scheme: out / f'{platform}-{scheme}.png')
PY
```

Read all four screenshots at `.state/markdown-highlighting/{desktop,phone}-{light,dark}.png`.
Comments, keywords, types, strings, and TOML section/key/value are distinct
in each scheme; the code box retains its padding and background, and the
prompt displays the alt text without an image. No phone layout change, so no
additional Simulator check was required. Full parity comparison is reserved
for the milestone close.
