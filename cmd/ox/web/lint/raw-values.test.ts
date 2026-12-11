import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { expect, test } from "vitest";

const web = resolve(import.meta.dirname, "..");

// flagged lints the files with the client's Biome configuration and returns
// the text each plugin diagnostic covers, by file.
function flagged(files: Record<string, string>): Record<string, string[]> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "raw-values-")));
  mkdirSync(join(dir, "src"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  const result = spawnSync(
    join(web, "node_modules/.bin/biome"),
    ["lint", "--reporter=github", `--config-path=${web}`, dir],
    { encoding: "utf8" },
  );
  const found: Record<string, string[]> = Object.fromEntries(Object.keys(files).map((name) => [name, []]));
  for (const match of result.stdout.matchAll(
    /^::error title=plugin,file=([^,]+),line=(\d+),endLine=\d+,col=(\d+),endColumn=(\d+)::/gm,
  )) {
    const [, file, line, col, endColumn] = match;
    const lines = readFileSync(file, "utf8").split("\n");
    found[relative(dir, file)].push(lines[Number(line) - 1].slice(Number(col) - 1, Number(endColumn) - 1));
  }
  rmSync(dir, { recursive: true });
  return found;
}

test("CSS outside tokens.css may not hold raw colors or lengths", () => {
  const css = `.white {
  padding: 8px;
  margin: 1.5rem;
  height: 100dvh;
  color: #fff;
  background: rgb(0 0 0 / 10%);
  border-color: oklch(1 0 0);
  color: white;
  border-width: 2px;
  margin: 1px;
  margin: 0;
  margin: 0px;
  width: 50%;
  border: 1px solid var(--color-separator);
  outline: 1px solid;
  gap: var(--space-2);
  color: transparent;
  color: currentColor;
  white-space: nowrap;
  transition-duration: 150ms;
  rotate: 90deg;
}
`;
  const tokens = ":root {\n  --space-1: 2px;\n  --color-label: light-dark(#000, white);\n}\n";
  const found = flagged({ "src/A.module.css": css, "src/tokens.css": tokens });
  expect(found["src/A.module.css"].sort()).toEqual(
    [
      "8px",
      "1.5rem",
      "100dvh",
      "#fff",
      "rgb(0 0 0 / 10%)",
      "oklch(1 0 0)",
      "white",
      "2px",
      "1px",
      "padding: 8px",
      "margin: 1.5rem",
      "margin: 1px",
    ].sort(),
  );
  expect(found["src/tokens.css"]).toEqual([]);
});

test("an inline style may not hold literal values", () => {
  const tsx = `export function A({ x }: { x: number }) {
  return <div style={{ width: 240, padding: "8px", color: "#fff", margin: 0, left: "50%", height: x, top: -8, right: +8, bottom: "-50%", minWidth: "0px", maxWidth: 0.0 }} />;
}
`;
  const found = flagged({ "src/A.tsx": tsx });
  expect(found["src/A.tsx"].sort()).toEqual(
    ["240", '"8px"', '"#fff"', "-8", "+8", 'padding: "8px"', "margin: 0"].sort(),
  );
});

test("spacing properties accept only the scale and explicit structural geometry", () => {
  const valid = [
    "padding: var(--space-1) var(--space-8)",
    "margin: 0 auto",
    "column-gap: var(--space-3)",
    "gap: 0 5%",
    "padding-bottom: calc(var(--space-6) + env(safe-area-inset-bottom))",
    "margin-block-end: calc(-1 * var(--space-6))",
    "width: calc(var(--icon-size) + var(--space-2))",
  ];
  const invalid = [
    "padding: calc(var(--space-4) + var(--space-1))",
    "margin-inline-start: calc(var(--icon-size) * -7 / 24)",
    "gap: var(--icon-size)",
    "padding-inline: var(--custom-spacing)",
    "row-gap: var(--space-99)",
    "margin: var(--space-2, var(--space-3))",
    "padding: calc(var(--safe-bottom) * 2)",
    "padding-top: var(--safe-top)",
    "padding-bottom: var(--safe-bottom)",
    "margin-block-end: calc(-1 * var(--space-5))",
  ];
  const css = `.a {\n${[...valid, ...invalid, "--space-2: var(--icon-size)", "--safe-top: var(--space-3)"].map((value) => `  ${value};`).join("\n")}\n}\n`;
  const found = flagged({ "src/Sheet.module.css": css });
  expect(found["src/Sheet.module.css"].sort()).toEqual([...invalid, "--space-2", "--safe-top"].sort());
});

test("only overlays may use visual viewport geometry for placement", () => {
  const placements = [
    "inset-block: var(--visible-inset-top) var(--visible-inset-bottom)",
    "height: var(--visible-height)",
    "top: calc(var(--visible-inset-top) + var(--space-2))",
  ];
  const css = `.level {\n  inset: 0;\n  max-height: calc(var(--visible-height) * 0.4);\n${placements.map((value) => `  ${value};`).join("\n")}\n}\n`;
  const found = flagged({
    "src/PhoneLayout.module.css": css,
    "src/Sheet.module.css": css,
    "src/Dialog.module.css": css,
  });
  expect(found["src/PhoneLayout.module.css"].sort()).toEqual(placements.sort());
  expect(found["src/Sheet.module.css"]).toEqual([]);
  expect(found["src/Dialog.module.css"]).toEqual([]);
});

test("inline styles cannot bypass spacing tokens or redefine the scale", () => {
  const tsx = `export function A({ width }: { width: number }) {
    return <div style={{ paddingInline: width, gap: width, '--space-2': width, '--safe-bottom': width, width }} />;
  }
`;
  const found = flagged({ "src/A.tsx": tsx });
  expect(found["src/A.tsx"].sort()).toEqual(
    ["paddingInline: width", "gap: width", "'--space-2': width", "'--safe-bottom': width"].sort(),
  );
});
