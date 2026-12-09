// @vitest-environment jsdom
import hljs from "highlight.js/lib/core";
import { afterEach, expect, it, vi } from "vitest";
import { type Preview, previewMarkdown, renderRow } from "./markdown.ts";

function documentOf(html: string) {
  return new DOMParser().parseFromString(html, "text/html").body;
}
function visible(preview: Preview) {
  return documentOf([...preview.stable, ...preview.open].map((b) => b.html.__html).join(""));
}
afterEach(() => vi.restoreAllMocks());

it("keeps prompt breaks, escapes markup, image alt text and code, and preserves safe links", () => {
  const code = '<img src="photo.png"> &\n';
  const text = `one\ntwo <u>raw</u> ![*<b>* & \\>](photo.png) [site](https://example.org) [unsafe](javascript:alert)\n\n\`\`\`HTML extra info\n${code}\`\`\`\n\n\`\`\`unknown\n${code}\`\`\`\n\n\`\`\`\n${code}\`\`\``;
  const row = { kind: "prompt", text } as const;
  const html = renderRow(row);
  expect(renderRow(row)).toBe(html);
  const prompt = documentOf(html.__html);
  expect(prompt.querySelector("br")).not.toBeNull();
  expect(prompt.querySelector("u, b, img")).toBeNull();
  expect(prompt.textContent).toContain("<u>raw</u> <b> & >");
  expect(prompt.querySelector("p")?.textContent).not.toContain("photo.png");
  const blocks = Array.from(prompt.querySelectorAll("pre code"));
  expect(blocks.map((block) => block.textContent)).toEqual([code, code, code]);
  expect(blocks[0].querySelector(".hljs-name")?.textContent).toBe("img");
  expect(blocks[1].childElementCount).toBe(0);
  expect(blocks[2].childElementCount).toBe(0);
  expect(Array.from(prompt.querySelectorAll("a"), (a) => a.href)).toEqual(["https://example.org/"]);
  expect(documentOf(renderRow({ ...row, kind: "reply" }).__html).querySelector("br")).toBeNull();
});

it("separates the reasoning summary without breaking cross-line link definitions", () => {
  const text = "See [notes].\nThe detail continues\non the next line.\n\n[notes]: https://example.org";
  const body = documentOf(renderRow({ kind: "reasoning", text }).__html);
  expect(body.querySelector("a")?.href).toBe("https://example.org/");
  const boundary = body.querySelector(".reasoning-break");
  expect(boundary?.previousSibling?.textContent).toBe(".");
  expect(boundary?.nextSibling?.textContent).toBe("The detail continues\non the next line.");
});

it.each([
  ["swift", "struct Point {}", ["struct"]],
  ["go", "package main", ["package"]],
  ["python", "def greet(): pass", ["def"]],
  ["javascript", "const x = 1;", ["const"]],
  ["typescript", "let p: string;", ["string"]],
  ["tsx", 'function View(p: Props) { return <div data-id="x" />; }', ["Props", "div"]],
  ["json", '{"count": 1}', ['"count"']],
  ["bash", 'echo "hello"', ["echo"]],
  ["rust", "fn main() {}", ["fn"]],
  ["c", "int main() {}", ["int"]],
  ["c++", "class Point {};", ["class"]],
  ["html", '<div id="x">Hello</div>', ["div"]],
  ["css", ".item { color: red; }", ["color"]],
  ["ruby", "def greet; end", ["def"]],
  ["java", "class Point {}", ["class"]],
  ["yaml", "count: 1", ["count:"]],
  ["toml", "[server]\nport = 8080", ["[server]", "port", "8080"]],
])("highlights %s fences", (language, code, lexemes) => {
  const text = `\`\`\`${language}\n${code}\n\`\`\``;
  const block = documentOf(renderRow({ kind: "reply", text }).__html).querySelector("pre code")!;
  expect(block.textContent).toBe(`${code}\n`);
  const marked = Array.from(block.querySelectorAll("span[class^='hljs-']"), (span) => span.textContent);
  expect(marked).toEqual(expect.arrayContaining(lexemes));
});

it("freezes only stable top-level blocks and resolves forward references in the finished document", () => {
  const highlight = vi.spyOn(hljs, "highlight");
  const nested = "const x = 1;\n";
  const count = (code: string) => highlight.mock.calls.filter(([source]) => source === code).length;
  let text = `[later][target]\r\n\r\n\`\`\`python\r\na\r\n\r\nb\r\n\`\`\`\r\n\r\n- loose\r\n\r\n  second paragraph\r\n\r\n  \`\`\`js\r\n  ${nested.trimEnd()}\r\n  \`\`\`\r\n`;
  const first = previewMarkdown(text);
  expect(visible(first).querySelector("code")?.textContent).toBe("a\n\nb\n");
  expect(count(nested)).toBe(1);
  expect(visible(first).querySelector("li code .hljs-keyword")?.textContent).toBe("const");
  text += "- another\r\n\r\n  ```js\r\n  let y =";
  const growing = previewMarkdown(text, first);
  expect(count(nested)).toBe(1);
  expect(visible(growing).querySelector("li code .hljs-keyword")?.textContent).toBe("const");
  expect(visible(growing).querySelectorAll("li code")[1].textContent).toBe("let y =");
  text += " 42;\r\n";
  const extended = previewMarkdown(text, growing);
  expect(count(nested)).toBe(1);
  expect(visible(extended).querySelectorAll("li code")[1].querySelector(".hljs-number")?.textContent).toBe("42");
  expect(visible(extended).querySelectorAll("li code")[1].textContent).toBe("let y = 42;\n");
  text += "  ```\r\n\r\n[target]: https://example.org\r\n";
  const next = previewMarkdown(text, extended);
  expect(next.stable[0]).toBe(first.stable[0]);
  expect(next.stable[1]).toBe(first.stable[1]);
  expect(visible(next).querySelectorAll("ul")).toHaveLength(1);
  expect(visible(next).querySelectorAll("li")).toHaveLength(2);
  text += "\r\nSee [later][target].";
  const last = previewMarkdown(text, next);
  expect(visible(last).querySelector("a")?.textContent).toBe("later");
  const finished = documentOf(renderRow({ kind: "reply", text }).__html);
  expect(finished.querySelectorAll('a[href="https://example.org"]')).toHaveLength(2);
  expect(finished.querySelectorAll("li p")).toHaveLength(3);
  expect(finished.querySelector("code")?.textContent).toBe("a\n\nb\n");
});

it("keeps a provisional table boundary open until its delimiter line ends", () => {
  const source = "paragraph\ncolumn A | column B\n---|---";
  const preview = previewMarkdown(source);
  expect(visible(preview).querySelector("table")).not.toBeNull();
  expect(preview.stable).toHaveLength(0);
  const invalidated = visible(previewMarkdown(`${source}x`, preview));
  expect(invalidated.querySelector("table")).toBeNull();
  expect(invalidated.querySelector("p")?.textContent).toBe(`${source}x`);
  const confirmed = previewMarkdown(`${source}\n`, preview);
  expect(confirmed.stable).toHaveLength(1);
  expect(visible(confirmed).querySelector("table")).not.toBeNull();
});

it("keeps a provisional heading marker open until its line ends", () => {
  const source = "paragraph\n#";
  const preview = previewMarkdown(source);
  expect(preview.stable).toHaveLength(0);
  expect(visible(previewMarkdown(`${source}not a heading`, preview)).querySelector("p")?.textContent).toBe(
    "paragraph\n#not a heading",
  );
});
