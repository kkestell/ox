import { expect, test } from "bun:test";
import {
  answered,
  countOf,
  type Find,
  type FindAnswer,
  hitsInFile,
  phraseSaid,
  stepped,
} from "../../src/web/find";
import { renderMarkdown } from "../../src/web/markdownPreview";
import phrases from "../../../crates/oxd/tests/fixtures/phrases.json";

const find = (path: string | null): Find => ({
  session: "a",
  path,
  text: "fox",
  answer: null,
  current: null,
  asked: 1,
});

const answer = (...hits: [number, number][]): FindAnswer => ({
  text: "fox",
  hits: hits.map(([entry, count]) => ({ entry, count })),
  newest: null,
  error: null,
});

/** Where `find` goes in `steps`, with what its bar says there. */
function walk(find: Find, by: 1 | -1, steps: number) {
  const places: string[] = [];
  for (let at = find; places.length < steps; at = stepped(at, by)) {
    const { entry, nth } = at.current ?? { entry: NaN, nth: NaN };
    places.push(`${entry}.${nth} ${countOf(at)}`);
  }
  return places;
}

test("a conversation's matches go from the newest back, and around", () => {
  const at = answered(find(null), answer([9, 2], [4, 1]));
  expect(walk(at, 1, 4)).toEqual([
    "9.1 1 of 3",
    "9.0 2 of 3",
    "4.0 3 of 3",
    "9.1 1 of 3",
  ]);
  expect(walk(at, -1, 2)).toEqual(["9.1 1 of 3", "4.0 3 of 3"]);
});

test("a file's matches go down from where the reader is, and around", () => {
  const at = answered(find("/a"), answer([2, 1], [5, 2]), 3);
  expect(walk(at, 1, 4)).toEqual([
    "5.0 2 of 3",
    "5.1 3 of 3",
    "2.0 1 of 3",
    "5.0 2 of 3",
  ]);
  const past = answered(find("/a"), answer([2, 1]), 3);
  expect(past.current).toEqual({ entry: 2, nth: 0 });
});

test("the match stays as more is said, and another text starts over", () => {
  const first = answered(find(null), answer([9, 1], [4, 1]));
  const older = stepped(first, 1);
  const later = answered(older, answer([12, 2], [9, 1], [4, 1]));
  expect(later.current).toBe(older.current);
  expect(countOf(later)).toBe("4 of 4");
  const other = { ...answer([12, 1], [4, 1]), text: "a fox" };
  expect(answered(later, other).current).toEqual({ entry: 12, nth: 0 });
});

test("the bar says when there are no matches, or none could be looked for", () => {
  expect(countOf(find(null))).toBe("");
  const none = answered(find(null), answer());
  expect(countOf(none)).toBe("Not found");
  expect(stepped(none, 1)).toBe(none);
  expect(countOf({ ...none, text: " " })).toBe("");
  const blank = answered(find(null), { ...none.answer!, text: "" });
  expect(countOf({ ...blank, text: "f" })).toBe("");
  const failed = { ...answer(), error: "no link" };
  expect(countOf(answered(find(null), failed))).toBe("Can’t search");
});

test("a file's text is found as it is, ignoring case", () => {
  expect(hitsInFile("a.b A.B\nacb\n\na.b", "a.b")).toEqual([
    { entry: 0, count: 2 },
    { entry: 3, count: 1 },
  ]);
  expect(hitsInFile("a\n b", " b")).toEqual([{ entry: 1, count: 1 }]);
  expect(hitsInFile("a", "")).toEqual([]);
});

/** The text of each block of `markdown` as the page shows it. */
function shown(markdown: string) {
  return renderMarkdown(markdown)
    .html.__html.replace(/(<\/?(p|li|pre|h\d|t[hd])\b[^>]*>)\n?/g, "\0")
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .split("\0");
}

test.each(phrases)(
  "the page finds as many as oxd of “$phrase” in $markdown",
  ({ markdown, phrase, count }) => {
    const matches = shown(markdown).flatMap(
      (text) => text.match(phraseSaid(phrase) ?? /$^/) ?? [],
    );
    expect(matches).toHaveLength(count);
  },
);
