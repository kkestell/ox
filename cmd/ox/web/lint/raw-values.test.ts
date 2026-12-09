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
    ["8px", "1.5rem", "100dvh", "#fff", "rgb(0 0 0 / 10%)", "oklch(1 0 0)", "white", "2px", "1px"].sort(),
  );
  expect(found["src/tokens.css"]).toEqual([]);
});

test("an inline style may not hold literal values", () => {
  const tsx = `export function A({ x }: { x: number }) {
  return <div style={{ width: 240, padding: "8px", color: "#fff", margin: 0, left: "50%", height: x, top: -8, right: +8, bottom: "-50%", minWidth: "0px", maxWidth: 0.0 }} />;
}
`;
  const found = flagged({ "src/A.tsx": tsx });
  expect(found["src/A.tsx"].sort()).toEqual(["240", '"8px"', '"#fff"', "-8", "+8"].sort());
});
