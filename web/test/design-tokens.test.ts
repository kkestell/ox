import { expect, test } from "bun:test";
import { cpSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");

// Exercise the real config, including the path exemptions and CSS import graph.
async function flagged(file: string, source: string) {
  using dir = mkdtempDisposableSync(join(tmpdir(), "ur-lint-"));
  cpSync(join(root, "biome.json"), join(dir.path, "biome.json"));
  cpSync(join(root, "lint"), join(dir.path, "lint"), { recursive: true });
  await Bun.write(
    join(dir.path, "src/web/tokens.css"),
    `:root {
    --space-1: 4px; --space-6: 24px; --fg: white; --safe-bottom: 0px;
    --visible-inset-top: 0px; --visible-height: 100dvh;
  }`,
  );
  await Bun.write(join(dir.path, "src/web", file), source);
  const result = Bun.spawnSync(
    [
      join(root, "node_modules/.bin/biome"),
      "lint",
      "--reporter=rdjson",
      "--max-diagnostics=none",
      "src",
    ],
    { cwd: dir.path },
  );
  expect(result.exitCode, result.stderr.toString()).toBe(1);
  type Position = { line: number; column: number };
  type Diagnostic = {
    location: { path: string; range: { start: Position; end: Position } };
  };
  const report = JSON.parse(result.stdout.toString()) as {
    diagnostics: Diagnostic[];
  };
  const lines = source.split("\n");
  return report.diagnostics
    .map(({ location }) => {
      expect(location.path).toBe(`src/web/${file}`);
      const { start, end } = location.range;
      return lines[start.line - 1]?.slice(start.column - 1, end.column - 1);
    })
    .sort();
}

test("raw values, including var fallbacks, require tokens; references must resolve", async () => {
  const css = `@import './tokens.css';
    .white {
      color: white; white-space: nowrap; background: #fff; color: currentColor;
      color: var(--fg); color: var(--typo); color: transparent;
      border: 1px solid var(--fg); outline-width: 1px; border-radius: 1px;
      color: var(--fg, red); width: var(--space-1, 8px);
      background: rgb(0 0 0 / 10%); border-color: oklch(1 0 0);
      height: 100dvh; width: 1.5rem; left: 0px; top: 50%; rotate: 90deg;
    }`;
  expect(await flagged("Card.css", css)).toEqual(
    [
      "white",
      "#fff",
      "--typo",
      "1px",
      "red",
      "8px",
      "rgb(0 0 0 / 10%)",
      "oklch(1 0 0)",
      "100dvh",
      "1.5rem",
    ].sort(),
  );
});

test("only the size a container is asked for may be raw", async () => {
  const css = `@import './tokens.css';
    @container (width < 540px) { .card { width: 8px; color: red; } }
    @container (300px < width < 400px) { .card { height: 9px; } }
    @media (width < 640px) { .card { color: var(--fg); } }`;
  expect(await flagged("Card.module.css", css)).toEqual(
    ["8px", "red", "9px", "640px"].sort(),
  );
});

test("spacing uses the defined scale and exact structural exceptions", async () => {
  const css = `@import './tokens.css';
    .card {
      padding: var(--space-1) 0; margin: 0 auto; gap: 0 5%;
      padding-bottom: calc(var(--space-6) + env(safe-area-inset-bottom));
      padding-bottom: calc(var(--space-1) + env(safe-area-inset-bottom));
      margin: calc(var(--space-1) * 2); gap: var(--space-1, 0);
      padding-inline: auto; row-gap: var(--space-2);
      --space-1: 0; --safe-bottom: 0;
    }`;
  expect(await flagged("Card.module.css", css)).toEqual(
    [
      "padding-bottom: calc(var(--space-1) + env(safe-area-inset-bottom))",
      "margin: calc(var(--space-1) * 2)",
      "gap: var(--space-1, 0)",
      "padding-inline: auto",
      "--space-2",
      "--space-1",
      "--safe-bottom",
    ].sort(),
  );
});

test("only modals may use viewport geometry, and anchored popovers to cap their height", async () => {
  const css = `@import './tokens.css';
    dialog:modal { top: var(--visible-inset-top); height: var(--visible-height); }
    .page { top: var(--visible-inset-top); height: var(--visible-height);
      max-height: var(--visible-height); }
    .popover[data-anchor] { bottom: var(--visible-height);
      max-height: calc(100% - var(--visible-height));
      & .list { max-height: calc(50% - var(--visible-height)); } }`;
  expect(await flagged("Dialog.module.css", css)).toEqual([
    "bottom: var(--visible-height)",
    "height: var(--visible-height)",
    "max-height: calc(50% - var(--visible-height))",
    "max-height: var(--visible-height)",
    "top: var(--visible-inset-top)",
  ]);
});

test("text selection is set for Safari too", async () => {
  const css = `.row { -webkit-user-select: none; user-select: none; }
    .number { user-select: none; }`;
  expect(await flagged("Row.module.css", css)).toEqual(["user-select: none"]);
});

test("JSX allows runtime dimensions but not literals, hidden keys or spacing overrides", async () => {
  const tsx = `const view = <div style={{
    width, height: y, top: 0, bottom: '-50%', left: '0px',
    right: -8, minWidth: 240, color: '#fff', transform: \`scale(\${x})\`,
    paddingInline: width, margin: 0, gap, '--space-1': x, '--safe-bottom': y,
    ...extra, [key]: x,
  }} />;
  const other = <div style={styles} />;`;
  expect(await flagged("View.tsx", tsx)).toEqual(
    [
      "-8",
      "240",
      "'#fff'",
      "`scale(${x})`",
      "paddingInline: width",
      "margin: 0",
      "gap",
      "'--space-1': x",
      "'--safe-bottom': y",
      "...extra",
      "[key]",
      "style={styles}",
    ].sort(),
  );
});
