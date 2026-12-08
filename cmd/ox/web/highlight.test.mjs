import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Parser } from "web-tree-sitter";
import { escapeCode, fileHtml, grammars, languageFor, languageOf } from "./src/languages.ts";
import { Syntax } from "./src/syntax.ts";

await Parser.init();
const pkg = (g) =>
  new URL(
    g === "swift"
      ? "grammars/swift/"
      : `node_modules/${["toml", "yaml"].includes(g) ? "@tree-sitter-grammars/" : ""}tree-sitter-${g === "tsx" ? "typescript" : g}/`,
    import.meta.url,
  );
const query = (g) => readFileSync(new URL(`${g === "swift" ? "" : "queries/"}highlights.scm`, pkg(g)), "utf8");
const jsx = readFileSync(new URL("queries/highlights-jsx.scm", pkg("javascript")), "utf8");
const compositions = {
  cpp: [query("c"), query("cpp")],
  javascript: [query("javascript"), jsx],
  typescript: [query("javascript"), query("typescript")],
  tsx: [query("javascript"), jsx, query("tsx")],
};
const source = {
  bash: "echo 'hello' # comment",
  c: "int main() { return 1; }",
  cpp: "class Example {};",
  css: "p { color: red; }",
  go: "func main() { fmt.Println(1) }",
  html: "<h1>Hello</h1>",
  json: '{"name": 42}',
  java: "class Example {}",
  javascript: "function example() { return 1; }",
  python: "def example():\n    return 1",
  ruby: "def example\n  puts 1\nend",
  rust: "fn main() {}",
  swift: 'let text = "hello"',
  toml: "name = 42",
  tsx: "const x = <Button />;",
  typescript: "const x: string = 'hello';",
  yaml: "name: 42",
};
const strip = (html) =>
  html
    .replaceAll(/<[^>]+>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&#13;", "\r")
    .replaceAll("&amp;", "&");
for (const grammar of grammars) {
  test(`${grammar} loads its real grammar and highlights`, async () => {
    const syntax = await Syntax.load({
      wasm: readFileSync(new URL(`tree-sitter-${grammar}.wasm`, pkg(grammar))),
      query: (compositions[grammar] ?? [query(grammar)]).join("\n"),
    });
    const html = syntax.lines(source[grammar]).join("\n");
    assert.match(html, /syntax-/);
    assert.equal(strip(html), source[grammar]);
    const text = "a < b && c\r\n😀\n\n";
    assert.equal(strip(syntax.lines(text).join("\n")), text);
  });
}
test("a more specific capture paints over a general property capture", async () => {
  const syntax = await Syntax.load({
    wasm: readFileSync(new URL("tree-sitter-go.wasm", pkg("go"))),
    query: query("go"),
  });
  const html = syntax.lines("func (b *Bucket) Take() { b.client.Run() }").join("");
  assert.match(html, /<span class="syntax-function">Take<\/span>/);
  assert.match(html, /<span class="syntax-function">Run<\/span>/);
  assert.match(html, /<span class="syntax-constant">client<\/span>/);
});
test("aliases match OxKit", () => {
  assert.equal(languageOf("Swift"), "swift");
  assert.equal(languageFor("src/file.tsx"), "tsx");
  assert.equal(languageFor("Gemfile"), "ruby");
  assert.equal(languageFor("unknown.xyz"), undefined);
});
test("file lines preserve text, including carriage returns and trailing newlines", () => {
  for (const text of ["", "\n", "one\n\nthree\n", "one\ntwo", "last\r", "a < b && c\r\n"]) {
    const result = fileHtml(text.split("\n").map(escapeCode), text);
    assert.equal(strip(result.html), text);
    assert.equal(result.lines, text ? text.split("\n").length - Number(text.endsWith("\n")) : 0);
  }
});
