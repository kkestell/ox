# Design tokens and the raw-value lint rule

## Goal

Deliver the tokens file and the lint rule on raw colors and lengths, the second
task of [milestone 1](../../docs/dev/web-ui/milestones/1-foundation.md) under
`AGENTS.md`'s "Web client" rules. Every color, spacing, radius, type size and
weight, border, shadow, and motion value is a token in `src/tokens.css`, with
light and dark values. `make lint-web` refuses a raw color or length anywhere
else in the client, allowing zero, percentages, and hairline borders. The
minimal shell takes its page background and text from the tokens in light and
dark, and `docs/dev/architecture.md` records how components consume tokens.
Scene: `make compare ONLY=parity-empty PLATFORM=desktop`, judged only on page
background and text color.

## Related code

- `cmd/ox/web/src/main.tsx`: entry point. It imports no CSS yet.
- `cmd/ox/web/src/App.tsx`: the shell, `<main aria-busy>` with an `<h1>Ox</h1>`.
  It has no styles.
- `cmd/ox/web/index.html`: no styles and no `color-scheme` meta.
- `cmd/ox/web/biome.json`: Biome 2.6.8 with the recommended preset. It lints
  CSS and has no `plugins`. `npm run lint` (`biome check . && tsc`) is
  `make lint-web`.
- `cmd/ox/web/vite.config.ts`: Vitest `include: ["src/**/*.test.ts"]`.
  `tsconfig.json` includes `src`, `tests`, and `*.ts`.
- `scripts/webshot.mjs:96`: `make compare` captures each scheme through
  Playwright's `colorScheme`, so the page must follow `prefers-color-scheme`.
- `docs/dev/web-ui/reference/parity-empty/desktop-{light,dark}.png`: sampled
  page `#fff`/`#1b1b1b`, title `#000`/`#fff`, empty-state text
  `rgb(0 0 0 / 50%)`/`rgb(255 255 255 / 55%)` over the page, sidebar
  `#ededed`/`#242424`, header `#fff`/`#222`, and column separator
  `#d5d5d5`/`#3e3e3e` (the separator token over the sidebar).
  `parity-menu-session` shows the dark menu at `#171717`.
- The earlier client's `theme.css` and `style.css` (`git show
  a70552f:cmd/ox/web/src/theme.css`) produced the references. Their Apple
  label, fill, and system colors match the sampled pixels and are the source of
  the color values below. The two token sets they carried are folded into one.

## Decisions

**Consumption.** `src/tokens.css` holds only `:root` custom properties and
`color-scheme: light dark`. Each color is `light-dark(<light>, <dark>)`, so
the page follows the system scheme with no script and no class on `<html>`. A
token that is the same in both schemes, such as a length, has one value.
`src/base.css` holds the element rules every page shares: the reset and the
`body` font, size, text color, and background. Each component styles itself in
a CSS module beside it (`Button.tsx` and `Button.module.css`), which Vite
supports with no configuration. Class names stay local to the component, and
values come only from `var(--…)`. `main.tsx` imports `tokens.css` and then
`base.css`, once. `App.tsx` needs no change: the page's background and text
come from `base.css`'s `body` rule.

**Scales.** Each scale is small and is taken from the references and the
earlier client's values. A value between two steps takes the nearest step.

| Kind        | Tokens                                                                                                                                                                                                                                                                                  |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Surfaces    | `--color-background` `#fff`/`#1b1b1b`, `--color-sidebar` `#ededed`/`#242424`, `--color-header` `#fff`/`#222`, `--color-popover` `#fff`/`#171717`                                                                                                                                           |
| Text        | `--color-label` `#000`/`#fff`, `--color-label-secondary` `rgb(0 0 0 / 50%)`/`rgb(255 255 255 / 55%)`, `--color-label-tertiary` `rgb(0 0 0 / 26%)`/`rgb(255 255 255 / 25%)`                                                                                                                 |
| Lines/fills | `--color-separator` `rgb(0 0 0 / 10%)`/`rgb(255 255 255 / 10%)`, `--color-fill` `rgb(120 120 128 / 16%)`/`rgb(120 120 128 / 32%)`, `--color-fill-subtle` `rgb(116 116 128 / 8%)`/`rgb(116 116 128 / 18%)`                                                                                  |
| Accents     | `--color-accent` `#007aff`/`#0a84ff`, `--color-on-accent` `#fff`, `--color-warning` `#ff9500`/`#ff9f0a`, `--color-destructive` `#ff3b30`/`#ff453a`, `--color-success` `#28cd41`/`#32d74b`                                                                                                     |
| Spacing     | `--space-1` … `--space-8`: 2, 4, 6, 8, 12, 16, 24, 32px                                                                                                                                                                                                                                 |
| Radius      | `--radius-sm` 6px, `--radius-md` 10px, `--radius-lg` 18px, `--radius-xl` 26px, `--radius-full` 9999px                                                                                                                                                                                   |
| Type        | `--font-sans` `-apple-system, system-ui, sans-serif`, `--font-mono` `ui-monospace, SFMono-Regular, Menlo, monospace`; `--text-xs` 11px, `--text-sm` 12px, `--text-md` 13px, `--text-lg` 15px, `--text-xl` 17px, `--text-2xl` 22px; `--weight-regular` 400, `--weight-semibold` 600, `--weight-bold` 700 |
| Border      | hairline `1px` is written in place; `--border-width-thick` 2px, `--focus-ring-width` 3px                                                                                                                                                                                                 |
| Shadow      | `--shadow-sm` `0 1px 2px rgb(0 0 0 / 5%)`, `--shadow-md` `0 4px 6px -1px rgb(0 0 0 / 10%), 0 2px 4px -2px rgb(0 0 0 / 10%)`, `--shadow-lg` `0 8px 24px rgb(0 0 0 / 12%)`                                                                                                                  |
| Motion      | `--duration-short` 150ms, `--duration-medium` 250ms, `--duration-loop` 1s, `--easing` `ease-in-out`                                                                                                                                                                                      |

The macOS and iOS text sizes (13 and 17px body) are both steps. Which steps
each layout uses is decided by the layout task. Dimensions outside these kinds,
such as a column width or a control height, are added to `tokens.css` by the
task that needs them, named for their use. Syntax colors are added the same way
when highlighting lands in milestone 3.

**Lint rule.** Two GritQL plugins in `cmd/ox/web/lint/`, registered in
`biome.json`'s `plugins`. Biome supports GritQL plugins for CSS and TSX, and
both patterns below were checked against Biome 2.6.8. Regex groups in GritQL
must be non-capturing (`(?:…)`), because a capturing group is read as a
variable and fails the plugin.

- `raw-css.grit` (`includes: ["**/*.css", "!**/src/tokens.css"]`) reports:
  - a `CssRegularDimension` with a length unit (px, em, rem, ex, ch, lh, rlh,
    the viewport and container units, pt, pc, cm, mm, in, q) unless its value
    is zero, or it is `1px` within a `CssGenericProperty` named `border`, a
    `border-<side>` or `border-…-width` longhand, `outline`, or
    `outline-width`;
  - every `CssColor` (hex);
  - every `CssFunction` named `rgb`, `rgba`, `hsl`, `hsla`, `hwb`, `lab`, `lch`,
    `oklab`, `oklch`, or `color`;
  - a `CssIdentifier` within a `CssGenericProperty` whose text is a CSS named
    color, matched case-insensitively against the full keyword list. The list
    does not include `transparent` and `currentColor`.

  Message: "Use a token from tokens.css for this value." Durations, angles, and
  `fr` are not lengths and pass. A media query's width is a length, so the
  layout task defines its breakpoint where the rule allows it.
- `raw-style.grit` (`includes: ["**/*.tsx"]`) reports a number, string, or
  template literal used as a `JsPropertyObjectMember` value within a
  `JsxAttribute` named `style`, unless it is `0` or a percentage string.
  React reads a bare number as pixels, so an inline style carries only values
  computed at runtime. Message: "Set literal styles in CSS with tokens from
  tokens.css."

## Check your assumptions

None.

## Test plan

- New `cmd/ox/web/lint/raw-values.test.ts` (Vitest). It guards the lint rule.
  No existing test runs Biome. It writes probe files into a fresh `mkdtemp`
  directory with a `src/` folder and runs
  `node_modules/.bin/biome lint --reporter=github --config-path=<web dir> <tmp>`.
  It collects each `::error title=plugin,…` line as file and flagged text, the
  text taken from `col`/`endColumn`, and asserts the exact set per file:
  - `src/A.module.css` flags `8px`, `1.5rem`, `100dvh`, `#fff`,
    `rgb(0 0 0 / 10%)`, `oklch(1 0 0)`, `white` (in `color: white`),
    `2px` in `border-width: 2px`, and `1px` in `margin: 1px`. It passes `0`,
    `0px`, `50%`, `1px` in `border: 1px solid var(--color-separator)` and
    `outline: 1px solid`, `var(--space-2)`, `transparent`, `currentColor`,
    `150ms`, `90deg`, and the selector `.white`.
  - `src/tokens.css` holding raw values has no diagnostics.
  - `src/A.tsx` flags `240`, `"8px"`, and `"#fff"` in a `style` object, and
    passes `0`, `"50%"`, and a variable.

  Each assertion fails before the plugins exist, since Biome then reports
  nothing. The page background and text in light and dark are appearance, so
  the visual check covers them, not a test.

## Implementation plan

1. `cmd/ox/web/src/tokens.css`: the scales above, with `color-scheme: light
   dark` on `:root`. A short header comment names the file as the only home of
   raw values.
2. `cmd/ox/web/src/base.css`: `*, *::before, *::after { box-sizing:
   border-box }`, `body { margin: 0 }`, and `body` `font-family: var(--font-sans)`,
   `font-size: var(--text-md)`, `color: var(--color-label)`, `background:
   var(--color-background)`, and `-webkit-text-size-adjust: 100%`.
3. `cmd/ox/web/src/main.tsx`: `import "./tokens.css"; import "./base.css";`
   before the app imports.
4. `cmd/ox/web/index.html`: `<meta name="color-scheme" content="light dark">`,
   so the browser paints the dark canvas before the CSS loads.
5. `cmd/ox/web/lint/raw-css.grit` and `lint/raw-style.grit`; register both in
   `biome.json` `plugins` with the `includes` above.
6. `cmd/ox/web/lint/raw-values.test.ts`; add `"lint/**/*.test.ts"` to
   `vite.config.ts`'s Vitest `include` and `"lint"` to `tsconfig.json`'s
   `include`.
7. Run `make test-web` and confirm that `make lint-web` passes on the client.
   Then run `make compare ONLY=parity-empty PLATFORM=desktop` and read both
   side-by-sides for page background and title color.

## Documentation updates

- `docs/dev/architecture.md`, "Web client": a "Styling" subsection after
  "Long lists". It states that `src/tokens.css` is the one home of design
  values, as custom properties with `light-dark()` following the system scheme;
  that `base.css` holds shared element rules; that each component styles
  itself in a CSS module beside it, reading values only through `var(--…)`;
  and that the Biome plugins in `cmd/ox/web/lint/` refuse raw colors and lengths
  elsewhere. It does not list the token values.
