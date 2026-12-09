# Review: Sidebar waiting mark knockout

## Scope and coverage

Reviewed the second-round waiting mark change in `Sidebar.tsx`,
`Sidebar.module.css`, and `tokens.css`, against the first round's staged
state described in `2026-12-08-019-sidebar-visual-close.md`. The change
keeps the sidebar milestone's waiting mark behavior and makes its exclamation
transparent, rather than painting it in the sidebar color. No separate brief
exists. The first round's other changes are outside this review.

The path follows Lucide's 24-unit CircleAlert geometry: a circle centered at
(12, 12) with an outer radius of 11 (including the original stroke), a rounded
2-unit-wide stroke spanning y=7 to y=13, and a radius-1 dot centered at
(12, 16). The original dot is a 0.01-unit horizontal line with rounded ends;
the difference is negligible. Even-odd fill and no stroke leave the two
interior subpaths unpainted, independent of the row's background. The
`createLucideIcon` call keeps Lucide's SVG wrapper and view box. The glyph
geometry is not a layout length or color; the rendered size and warning color
remain token-driven. Only `DesktopLayout.module.css` still reads the sidebar
surface token, and `App` mounts that layout only at desktop widths, so the
removed phone override has no remaining consumer. The mark still has its
`Waiting` accessible label through the containing image role, and the hidden
SVG does not contribute a duplicate label. The select button still references
the mark as its description.

Gaps:

- This review checks SVG geometry and rendering attributes, not visual parity
  screenshots or the iOS Simulator. The visual closing check is separate.

## Summary

| ID | Severity | Category    | Fix   | Title                             |
| -- | -------- | ----------- | ----- | --------------------------------- |
| F1 | Low      | Correctness | Fixed | Custom icon lacks a React path key |

## F1. Custom icon lacks a React path key

Low · Correctness · Fixed · `cmd/ox/web/src/Sidebar.tsx:51`

Lucide creates the SVG's children from an array of React elements. Without a
key, rendering the waiting mark logs a React development warning. Lucide's
built-in icon nodes include keys for this reason. The warning has no visible
effect on the icon, but adds noise to the development console.

### Evidence

Rendering the custom icon with `renderToStaticMarkup` in development mode
emitted `Each child in a list should have a unique "key" prop.` The installed
Lucide implementation maps the node array to child elements, forwarding the
attributes (including the key) to React.

### Fix

Give the path a stable `key: "disc"`. Rendering the fixed icon produces the
same SVG attributes and path, with no warning.

## Checks run

- Compared the first-round and second-round CSS blobs, and inspected Lucide's
  installed icon definition and SVG builder, the row styles and accessible
  description, and all consumers of `--color-sidebar`.
- `make lint-web`: Biome and TypeScript passed before and after F1.
- `npm --prefix cmd/ox/web test`: 50 Vitest tests passed; 70 Playwright tests
  passed with 10 layout-specific skips before F1. The trailing mark test
  verifies the `Waiting` description in both layouts. No tests were added.
- Rendered the custom icon with React's development server renderer before
  and after F1; the missing-key warning is gone and the SVG is unchanged.

## Verdict

F1 is fixed. The knockout meets the requested behavior, retains the existing
Lucide geometry and accessibility, and removes an unused phone token override.
No product decision is required.
