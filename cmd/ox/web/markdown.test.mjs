// Mirrors OxKit's MarkdownTests: the chunker, and the blocks a chunk renders.
import assert from "node:assert/strict";
import { test } from "node:test";
import { appendChunk, isBlank, newChunker, openChunk, renderInline, renderMarkdown } from "./src/markdownIt.ts";

const samples = [
  "# Title\n\nIntro *text* with `code`.\n\n## Part\n\nMore.\n",
  "1. one\n\n2. two\n\n   still two\n\n3. three\n\nAfter the list.\n",
  "- a\n  - b\n    - c\n- d\n\n* e\n\nend\n",
  "Before.\n\n```swift\nlet a = 1\n\n\nlet b = 2\n```\n\nAfter.\n",
  "| a | b |\n|---|---|\n| 1 | **2** |\n|  | 4 |\n\nText.\n",
  "> quoted\n> - item\n\n>more\n\nplain\n",
  "- a\n\n- b\n\n+ c\n\n> q\n> r\n\nend\n",
];

// chunks feeds fragments to a chunker and returns every chunk, the rest
// included.
function chunks(fragments) {
  const chunker = newChunker();
  const result = fragments.flatMap((fragment) => appendChunk(chunker, fragment));
  const rest = openChunk(chunker);
  if (!isBlank(rest)) result.push(rest);
  return result;
}

const html = (text) => renderMarkdown(text).html;

for (const text of samples) {
  test(`every split of ${JSON.stringify(text.slice(0, 16))} yields the same chunks`, () => {
    const whole = chunks([text]);
    assert.equal(whole.join(""), text);
    for (let offset = 0; offset <= text.length; offset++) {
      assert.deepEqual(chunks([text.slice(0, offset), text.slice(offset)]), whole, `split at ${offset}`);
    }
    assert.deepEqual(chunks([...text]), whole);
  });

  test(`the chunks of ${JSON.stringify(text.slice(0, 16))} render as the whole text`, () => {
    const whole = chunks([text]);
    assert.ok(whole.length > 1);
    assert.equal(whole.map(html).join(""), html(text));
  });
}

test("a fence split mid-marker closes", () => {
  const fragments = ["Intro.\n\n``", "`\ncode\n\nmore\n``", "`\n\nafter\n"];
  assert.deepEqual(chunks(fragments), ["Intro.\n\n", "```\ncode\n\nmore\n```\n\n", "after\n"]);
  assert.deepEqual(renderMarkdown("```\ncode\n\nmore\n```\n\n").codes, [{ language: undefined, code: "code\n\nmore" }]);
});

test("a chunk renders its blocks", () => {
  const text = "## Head\n\n1. one\n2. two\n   - nested\n\n> quoted\n\n| a | b |\n|---|---|\n|  | 2 |\n\n---\n";
  assert.equal(
    html(text),
    "<h2>Head</h2>" +
      '<ul><li style="--depth:0"><span class="marker" aria-hidden="true">1.</span><span>one</span></li>' +
      '<li style="--depth:0"><span class="marker" aria-hidden="true">2.</span><span>two</span></li>' +
      '<li style="--depth:1"><span class="marker" aria-hidden="true">◦</span><span>nested</span></li></ul>' +
      "<blockquote><p>quoted</p></blockquote>" +
      '<div class="table" role="table" style="--columns:2">' +
      '<div role="row"><div role="columnheader">a</div><div role="columnheader">b</div></div><hr>' +
      '<div role="row"><div role="cell"></div><div role="cell">2</div></div></div>' +
      "<hr>",
  );
});

test("a code block names its language and holds its text", () => {
  const { html: rendered, codes } = renderMarkdown("Text.\n\n```swift\nlet a = 1 < 2\n```\n");
  assert.deepEqual(codes, [{ language: "swift", code: "let a = 1 < 2" }]);
  assert.match(rendered, /<pre><code data-code="0" data-language="swift">let a = 1 &lt; 2<\/code><\/pre>/);
});

test("a code block the highlighter has colored renders colored", () => {
  const colored = '<span class="keyword">let</span>';
  const { html: rendered } = renderMarkdown("```swift\nlet\n```\n", () => colored);
  assert.match(rendered, /<code data-code="0" data-language="swift"><span class="keyword">let<\/span><\/code>/);
});

test("deep nesting renders at most 16 quotes and 16 list levels", () => {
  const quotes = html(`${">".repeat(60)} x\n`);
  assert.equal(quotes.split("<blockquote>").length - 1, 16);
  const items = html(Array.from({ length: 40 }, (_, i) => `${"  ".repeat(i)}- x`).join("\n"));
  const depths = [...items.matchAll(/--depth:(\d+)/g)].map((m) => Number(m[1]));
  assert.deepEqual(
    depths,
    Array.from({ length: 16 }, (_, i) => i),
  );
  assert.equal(items.split("<li").at(-1).split("<br>").length, 25);
});

test("only web and mail links stay links", () => {
  assert.equal(
    renderInline("[x](javascript:alert(1)) [y](https://example.com) [z](mailto:a@b.c)"),
    'x <a href="https://example.com" target="_blank" rel="noopener noreferrer">y</a> ' +
      '<a href="mailto:a@b.c" target="_blank" rel="noopener noreferrer">z</a>',
  );
});

test("raw HTML and images stay text", () => {
  assert.equal(html("a <b>bold</b> ![alt](https://example.com/i.png)"), "<p>a &lt;b&gt;bold&lt;/b&gt; alt</p>");
});

test("a soft line break is a space and a hard one a break", () => {
  assert.equal(html("a\nb"), "<p>a b</p>");
  assert.equal(html("a  \nb"), "<p>a<br>b</p>");
});

test("a list item's paragraphs and code join as its lines", () => {
  assert.equal(
    html("- a\n\n  b\n\n  ```\n  c\n  ```\n"),
    '<ul><li style="--depth:0"><span class="marker" aria-hidden="true">•</span><span>a<br>b<br>c</span></li></ul>',
  );
});
