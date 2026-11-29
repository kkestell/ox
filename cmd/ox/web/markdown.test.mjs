import assert from "node:assert/strict";
import { test } from "node:test";
import { chat, file, incremental } from "./src/markdownIt.ts";

const documents = [
  "# Title\n\nA paragraph\nwith two lines.\n\n- one\n- two\n  - nested\n- three\n\nAfter.\n",
  "1. a\n\n1\n1. b\n\n2. c\n",
  "- loose\n\n- list\n\n  continued\n\n- end",
  "```js\nconst a = 1;\n\n\nconst b = 2;\n```\n\nDone",
  "```\nnever closed\n\nstill code\n",
  "| a | b |\n| - | - |\n| 1 | 2 |\n| 3 | 4 |\n\nafter table\n",
  "Setext\n======\n\nText\n---\n\n## ATX ##\n",
  "> quote\n> more\n\n> second\n\nplain",
  "    indented code\n\n    more\n\ntext",
  "hard  \nbreak\\\nhere\n\nlink https://example.com and [x](https://example.com/x)",
  "Uses [ref] before.\n\nMore text.\n\n[ref]: https://example.com\n\nAfter.\n",
  "ends without newline",
  "line one\r\n\r\nline two\r\n- a\r\n- b",
];

// chunkings splits text into the pieces it arrives in.
function chunkings(text) {
  let seed = 7;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const sized = [];
  for (let i = 0; i < text.length; ) {
    const n = 1 + Math.floor(random() * 9);
    sized.push(text.slice(i, i + n));
    i += n;
  }
  return [[text], [...text], text.match(/[^\n]*\n|[^\n]+/g) ?? [], sized];
}

// check feeds the chunks through an incremental renderer and compares each
// state with a whole-text render.
function check(md, chunks) {
  const render = incremental(md);
  let text = "";
  let html = "";
  for (const chunk of chunks) {
    text += chunk;
    const { reset, appended, tail } = render.update(text);
    if (reset) html = "";
    html += appended;
    assert.equal(html + tail, md.render(text), JSON.stringify(text));
  }
}

test("incremental rendering equals a whole-text render after every chunk", () => {
  for (const md of [chat, file]) {
    for (const doc of documents) {
      for (const chunks of chunkings(doc)) check(md, chunks);
    }
  }
});

test("text that does not extend the previous text starts over", () => {
  const render = incremental(chat);
  render.update("first\n\nsecond\n\nthird");
  const { reset, appended, tail } = render.update("unrelated");
  assert.equal(reset, true);
  assert.equal(appended + tail, chat.render("unrelated"));
});

test("blocks settle while a long reply streams", () => {
  const render = incremental(chat);
  let text = "";
  let appended = "";
  let tail = "";
  for (let i = 0; i < 50; i++) {
    text += `paragraph ${i}\n\n`;
    const update = render.update(text);
    appended += update.appended;
    tail = update.tail;
  }
  assert.ok(appended.includes("paragraph 0"));
  assert.ok(appended.includes("paragraph 48"));
  assert.ok(tail.includes("paragraph 49"));
  assert.ok(!tail.includes("paragraph 48"));
});
