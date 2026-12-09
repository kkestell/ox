import { expect, it } from "vitest";
import { branchHalves, fileLanguage, fileOrder, gitChanges, previewHeading, previewTarget } from "./files.ts";
import { parseRoute } from "./route.ts";
import { highlightCode } from "./syntax.ts";

it("derives headings from the selected item and actual session directory", () => {
  const nested = previewTarget(parseRoute("#a/files/src/main.go"))!;
  expect(previewHeading(nested)).toEqual({ title: "main.go", subtitle: undefined });
  expect(previewHeading(nested, "/worktree/a")).toEqual({ title: "main.go", subtitle: "/worktree/a/src" });
  expect(previewHeading(previewTarget(parseRoute("#a/files/README"))!, "/worktree/a")).toEqual({
    title: "README",
    subtitle: "/worktree/a",
  });
  expect(previewHeading(previewTarget(parseRoute("#a/image/one"))!, "/worktree/a")).toEqual({ title: "Image" });
  expect(previewTarget(parseRoute("#a/files"))).toBeUndefined();
  expect(previewTarget(parseRoute("#a"))).toBeUndefined();
});

it("maps supported extensions to registered languages and leaves others literal", () => {
  for (const [suffix, language] of Object.entries({
    swift: "swift",
    go: "go",
    py: "python",
    js: "javascript",
    jsx: "javascript",
    ts: "typescript",
    tsx: "typescript",
    json: "json",
    sh: "bash",
    rs: "rust",
    c: "c",
    cpp: "cpp",
    html: "xml",
    xml: "xml",
    css: "css",
    rb: "ruby",
    java: "java",
    yml: "yaml",
    toml: "ini",
  })) {
    expect(fileLanguage(`src/file.${suffix}`)).toBe(language);
    expect(highlightCode("<tag>", language)).toContain("&lt;");
  }
  for (const file of ["README", "file.txt", "file.__proto__", "dir.ts/file", "notes.md"])
    expect(fileLanguage(file)).toBeUndefined();
});

it("splits branch names into complete characters so either end can be clipped at the middle", () => {
  expect(branchHalves("ox/alpha")).toEqual(["ox/a", "lpha"]);
  expect(branchHalves("a👩‍💻e\u0301")).toEqual(["a👩‍💻", "e\u0301"]);
});

it("orders only listed entries and projects exact and descendant changes over the whole directory", () => {
  const git = gitChanges({
    files: [
      { path: "src/new/a", status: "added", added: 10, removed: 0 },
      { path: "src/edit", status: "modified", added: 2, removed: 3 },
      { path: "legacy/gone", status: "deleted", added: 0, removed: 5 },
      { path: "__proto__", status: "added", added: 1, removed: 0 },
      { path: "swap", status: "added", added: 3, removed: 0 },
      { path: "swap/lost", status: "deleted", added: 0, removed: 2 },
    ],
  });
  const rows = fileOrder([
    ...["__proto__", "file10", "file2", "swap"].map((name) => ({ name, folder: false })),
    ...["src", "legacy"].map((name) => ({ name, folder: true })),
  ]);
  expect(rows.map(({ name }) => [name, git.statuses.get(name)])).toEqual([
    ["legacy", "deleted"],
    ["src", "modified"],
    ["__proto__", "added"],
    ["file2", undefined],
    ["file10", undefined],
    ["swap", "added"],
  ]);
  expect(git.statuses.get("src/new")).toBe("added");
  expect(git.statuses.get("src/new/a")).toBe("added");
  expect(git.statuses.get("src/edit")).toBe("modified");
  expect(git).toMatchObject({ added: 16, removed: 10, branch: undefined });
});
