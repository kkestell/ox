import { expect, it } from "vitest";
import {
  branchHalves,
  fileLanguage,
  fileOrder,
  gitChanges,
  linkTarget,
  markdownFile,
  previewHeading,
  previewTarget,
  renderedFileLinks,
  sessionFileLinks,
} from "./files.ts";
import type { ListedSession, Workspace } from "./protocol.ts";
import { parseRoute } from "./route.ts";
import { highlightCode } from "./syntax.ts";

const links = { session: "Aa1", directory: "/work", base: "/work", checkouts: ["/repo", "/work"] };

it("resolves links from the author into the viewing session's workspace", () => {
  for (const href of [
    "src/a.ts",
    "./src/../src/a.ts",
    "/work/src/a.ts",
    "file:///work/src/a.ts",
    "src/a.ts#L20",
    "src/a.ts:20",
    "src/a.ts:20:4?raw",
  ]) {
    expect(linkTarget(href, links)).toEqual({ kind: "file", path: "src/a.ts" });
  }
  expect(linkTarget("../rate%20%231.ts", { ...links, directory: "/work/", base: "/work/src" })).toEqual({
    kind: "file",
    path: "rate #1.ts",
  });
  for (const href of ["file://localhost/repo/docs/a.md#L2", "/repo/docs/a.md:4", "docs/a.md"]) {
    expect(linkTarget(href, { ...links, base: "/repo" })).toEqual({ kind: "file", path: "/repo/docs/a.md" });
  }
  for (const href of [
    "/etc/hosts",
    "/worktree/a",
    "../a",
    "/work",
    "/repo",
    "/repo2/x",
    "file://host/repo/a",
    ".",
    "%zz",
    "",
    "?raw",
  ]) {
    expect(linkTarget(href, links)).toEqual({ kind: "unavailable" });
  }
  expect(linkTarget("a", { ...links, base: undefined })).toEqual({ kind: "unavailable" });
  expect(linkTarget("/work/a", { ...links, base: undefined })).toEqual({ kind: "file", path: "a" });
  expect(linkTarget("#install", links)).toEqual({ kind: "fragment", id: "install" });
  expect(linkTarget("#install")).toEqual({ kind: "fragment", id: "install" });
  expect(linkTarget("#")).toEqual({ kind: "fragment", id: "" });
  expect(linkTarget("#%C3%BCber")).toEqual({ kind: "fragment", id: "über" });
  expect(linkTarget("#%zz")).toEqual({ kind: "unavailable" });
  for (const href of ["https://example.org", "mailto:sam@example.org", "//host"]) {
    expect(linkTarget(href)).toEqual({ kind: "external" });
  }
});

it("renders Markdown files by extension", () => {
  for (const path of ["README.md", "docs/Guide.MD", "notes.markdown"])
    expect(markdownFile({ kind: "file", path })).toBe(true);
  for (const path of ["md", "notes.mdx", "README.md.txt"]) expect(markdownFile({ kind: "file", path })).toBe(false);
  expect(markdownFile({ kind: "image", image_id: "a.md" })).toBe(false);
});

it("derives stable link scope from the original checkout and active worktrees of the viewer's workspace", () => {
  const session = (session_id: string, directory: string, extra?: Partial<ListedSession>): ListedSession => ({
    session_id,
    directory,
    label: session_id,
    harness: "pi",
    created_at: "",
    state: "idle",
    ...extra,
  });
  const viewer = session("viewer", "/work");
  const workspace: Workspace = {
    workspace_id: "repo",
    path: "/repo",
    created_at: "",
    sessions: [
      viewer,
      session("active", "/worktrees/active/project", {
        worktree: "/worktrees/active",
        child: { parent_id: "viewer", name: "active", title: "Active" },
      }),
      session("archived", "/worktrees/archived", { worktree: "/worktrees/archived", archived: true }),
      session("child", "/other", { child: { parent_id: "viewer", name: "child", title: "Child" } }),
    ],
  };
  const listing = [workspace, { ...workspace, workspace_id: "outside", path: "/outside", sessions: [] }];
  const scoped = sessionFileLinks(listing, "viewer");
  expect(scoped?.checkouts).toEqual(["/repo", "/worktrees/active/project"]);
  expect(sessionFileLinks(listing, "archived")).toBeUndefined();
  expect(sessionFileLinks([{ ...workspace }, listing[1]], "viewer")).toBe(scoped);
  const added = session("new", "/worktrees/new", { worktree: "/worktrees/new" });
  const expanded = sessionFileLinks([{ ...workspace, sessions: [...workspace.sessions, added] }], "viewer");
  expect(expanded).not.toBe(scoped);
  expect(expanded?.checkouts).toContain(added.directory);
});

it("resolves a rendered file's relative links from its own folder", () => {
  const nested = renderedFileLinks(links, "docs/guide/README.md");
  expect(linkTarget("../setup.md", nested)).toEqual({ kind: "file", path: "docs/setup.md" });
  const original = renderedFileLinks(links, "/repo/docs/guide/README.md");
  expect(linkTarget("../setup.md", original)).toEqual({ kind: "file", path: "/repo/docs/setup.md" });
  expect(linkTarget("src/a.ts", renderedFileLinks(links, "README.md"))).toEqual({ kind: "file", path: "src/a.ts" });
  expect(renderedFileLinks(undefined, "README.md")).toBeUndefined();
});

it("derives headings from the selected item and actual session directory", () => {
  const nested = previewTarget(parseRoute("#a/files/src/main.go"))!;
  expect(previewHeading(nested)).toEqual({ title: "main.go", subtitle: undefined });
  expect(previewHeading(nested, "/worktree/a")).toEqual({ title: "main.go", subtitle: "/worktree/a/src" });
  expect(previewHeading(previewTarget(parseRoute("#a/files/README"))!, "/worktree/a")).toEqual({
    title: "README",
    subtitle: "/worktree/a",
  });
  expect(previewHeading(previewTarget(parseRoute("#a/files//repo/docs/notes.md"))!, "/worktree/a")).toEqual({
    title: "notes.md",
    subtitle: "/repo/docs",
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
    md: "markdown",
  })) {
    expect(fileLanguage(`src/file.${suffix}`)).toBe(language);
    expect(highlightCode("<tag>", language)).toContain("&lt;");
  }
  for (const file of ["README", "file.txt", "file.__proto__", "dir.ts/file"])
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
