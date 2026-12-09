import { expect, it } from "vitest";
import { fileOrder, gitChanges } from "./files.ts";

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
