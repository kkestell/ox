import { expect, test } from "bun:test";
import {
  excerptOf,
  pathsIn,
  type Preview,
  preview,
  renderMarkdown,
  withFrontMatter,
} from "../../src/web/markdownPreview";

const whole = (text: string) => renderMarkdown(text).html.__html;

const joined = ({ finished, open }: Preview) =>
  [...finished, ...open].map((block) => block.html.__html).join("");

/** Replies that test where a block can end, and what can change it. */
const replies = [
  "Plain text\nthat wraps.\n\nA second paragraph.",
  "# Heading\n\nSetext\n===\n\nThen\n---\n\ntext",
  "- one\n- two\n\n- three, now loose\n\nAfter the list.",
  "1. first\n2. second\n\n   continued under second\n3. third",
  "> quoted\nlazy line\n\n> again\n\nout",
  // A language that is not highlighted: an open fence stays plain.
  "```text\nconst a = 1;\n\nconst b = 2;\n```\n\nAfter the fence.",
  "```\nnever closed\n\nstill code",
  // Lines that look like closing fences but are not, and one that is.
  "```text\na\n    ```\n``\n~~~\nstill code\n````\nafter",
  "~~~~text\n~~~\ncode\n~~~~~\nafter",
  "| a | b |\n| - | - |\n| 1 | 2 |\n\nAfter the table.",
  "[ref]: https://example.com\n\nUses [a link][ref].\n\nMore.",
  "    indented code\n\nparagraph\n\n***\n\n<b>not html</b>",
  "Text with https://example.com and `code` and **bold**.",
];

test("at every prefix of a reply, its blocks render what the whole prefix does", () => {
  for (const reply of replies) {
    let previous: Preview | undefined;
    for (let end = 0; end <= reply.length; end++) {
      const text = reply.slice(0, end);
      previous = preview(text, previous);
      expect(joined(previous)).toBe(whole(text));
    }
  }
});

test("streamed in uneven chunks, a reply renders the same", () => {
  for (const reply of replies) {
    for (const size of [2, 7, 13]) {
      let previous: Preview | undefined;
      for (let end = 0; end < reply.length + size; end += size) {
        const text = reply.slice(0, end);
        previous = preview(text, previous);
        expect(joined(previous)).toBe(whole(text));
      }
    }
  }
});

test("a chunk parses only the open tail, and finished blocks keep their HTML", () => {
  const first = preview("One.\n\nTwo.\n\nThree");
  // Two is open while the line after it is: it could still be its own.
  expect(first.finished.map((block) => block.html.__html)).toEqual([
    "<p>One.</p>\n",
  ]);
  expect(first.offset).toBe("One.\n\n".length);
  const next = preview("One.\n\nTwo.\n\nThree, more\n\nFour\n", first);
  expect(next.finished[0]).toBe(first.finished[0]);
  expect(next.finished.map((block) => block.html.__html)).toEqual([
    "<p>One.</p>\n",
    "<p>Two.</p>\n",
    "<p>Three, more</p>\n",
  ]);
  expect(next.open.map((block) => block.html.__html)).toEqual([
    "<p>Four</p>\n",
  ]);
});

test("a fence finishes once its closing line ends, and keeps its HTML through the text after it", () => {
  const fence = "```ts\nconst a = 1;\n```\n";
  const first = preview(`${fence}\nThe`);
  expect(first.finished).toHaveLength(1);
  expect(first.finished[0]?.html.__html).toContain(
    '<span class="hljs-keyword">const</span>',
  );
  // Words after it parse alone, and the finished blocks stay one array.
  const next = preview(`${fence}\nThe code`, first);
  expect(next.finished).toBe(first.finished);
  expect(next.offset).toBe(first.offset);
});

test("a fence's closing line finishes nothing until it ends, nor indented four spaces", () => {
  expect(preview("```ts\nconst a = 1;\n```").finished).toEqual([]);
  expect(preview("```ts\nconst a = 1;\n    ```\n").finished).toEqual([]);
});

test("a reference defined after its use links once the whole reply renders", () => {
  // A streaming reply cannot know a later definition is coming; its row
  // renders the whole reply once it has finished.
  const text = "Uses [a link][ref].\n\nMore.\n\n[ref]: https://example.com";
  expect(whole(text)).toContain('<a href="https://example.com"');
});

test("after a reference definition, nothing finishes", () => {
  const text = "[ref]: https://example.com\n\nOne.\n\nTwo.\n\nThree";
  expect(preview(text).finished).toEqual([]);
});

test("raw HTML is escaped, images show their alt text, and links open apart", () => {
  const html = whole(
    "<script>alert(1)</script>\n\n![a cat](https://example.com/cat.png) [site](https://example.com) [bad](javascript:alert(1))",
  );
  expect(html).not.toContain("<script>");
  expect(html).not.toContain("<img");
  expect(html).toContain("a cat");
  expect(html).toContain(
    '<a href="https://example.com" target="_blank" rel="noopener noreferrer">site</a>',
  );
  expect(html).not.toContain(`href="javascript`);
});

test("a link the page can't open shows as its text", () => {
  expect(
    whole("[a](b.md), [**c**](#d), [e](//f.g) and [h](mailto:i@j.k)"),
  ).toBe(
    '<p>a, <strong>c</strong>, e and <a href="mailto:i@j.k" target="_blank" rel="noopener noreferrer">h</a></p>\n',
  );
});

test("code and links that name a file lead to it, and others show as text", () => {
  const text =
    "`a.ts:3`, `b.ts`, [the `a.ts` file](a.ts#L5-L6), [b](b.ts), [web](https://c.ts) and ```a.ts```\n\n```\na.ts\n```";
  expect(pathsIn(text)).toEqual(["a.ts", "b.ts"]);
  const files = new Map([["a.ts", "/work/a.ts"]]);
  expect(renderMarkdown(text, files).html.__html).toBe(
    '<p><a href="file:///work/a.ts#L3-L3"><code>a.ts:3</code></a>, <code>b.ts</code>, ' +
      '<a href="file:///work/a.ts#L5-L6">the <code>a.ts</code> file</a>, b, ' +
      '<a href="https://c.ts" target="_blank" rel="noopener noreferrer">web</a> and ' +
      '<a href="file:///work/a.ts"><code>a.ts</code></a></p>\n' +
      "<pre><code>a.ts\n</code></pre>\n",
  );
});

test("the YAML a file starts with is code, and a rule further on is not", () => {
  const html = whole(withFrontMatter("---\nname: ox\n---\n# Title\n"));
  expect(html).toStartWith('<pre><code class="language-yaml">');
  expect(html).toEndWith("</code></pre>\n<h1>Title</h1>\n");
  const rules = "One\n\n---\n\nTwo\n\n---\n";
  expect(withFrontMatter(rules)).toBe(rules);
});

test("a fence stays plain while open, and is highlighted once finished", () => {
  const open = preview("```ts\nconst a = 1;\n");
  expect(open.open[0]?.html.__html).toBe(
    '<pre><code class="language-ts">const a = 1;\n</code></pre>\n',
  );
  const closed = preview("```ts\nconst a = 1;\n```\n\nAfter\n", open);
  expect(closed.finished[0]?.html.__html).toContain(
    '<span class="hljs-keyword">const</span>',
  );
});

test("known languages are highlighted, and others are escaped", () => {
  expect(whole("```ts\nconst a = 1;\n```")).toContain(
    '<span class="hljs-keyword">const</span>',
  );
  expect(whole("```nope\n<a>\n```")).toContain("&lt;a&gt;");
});

test("an excerpt's first line renders without links, and the rest follows it", () => {
  expect(excerptOf("\n  See **the** [notes](https://a.b)\n\n- one\n")).toEqual({
    first: { __html: "See <strong>the</strong> notes" },
    rest: "- one",
  });
  expect(excerptOf("<b>One</b> line")).toEqual({
    first: { __html: "&lt;b&gt;One&lt;/b&gt; line" },
    rest: "",
  });
});
