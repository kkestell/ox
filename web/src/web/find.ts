// Finding a phrase in a conversation or a file: where it is, and which of the
// matches the user is at. oxd finds those of a conversation, and the page those
// of a file. No DOM here.

import type { Hit, SessionId } from "./session";

/** One match: the `nth` of its entry or line, from 0. */
export type Match = { readonly entry: number; readonly nth: number };

/** What the user finds. */
export type Find = {
  session: SessionId;
  /** The file it is in, by absolute path, or null for the conversation. */
  path: string | null;
  text: string;
  /** What was found last, which can be for a `text` from before. */
  answer: FindAnswer | null;
  /**
   * The match the user is at. It stays the same object until they move, so
   * that the page goes to each once.
   */
  current: Match | null;
  /** How often the user has asked for the field, which then takes the focus. */
  asked: number;
};

export type FindAnswer = {
  text: string;
  /**
   * Where the matches are, in the order Return goes to them: a conversation's
   * newest entry first, and a file's lines from its top.
   */
  hits: readonly Hit[];
  /** The conversation's newest entry at the time, as one after it can match. */
  newest: number | null;
  /** Why there is none, if it could not look. */
  error: string | null;
};

/**
 * Matches `text` as a phrase in what was said, as oxd does: any space in it
 * stands for any other, and for the end of a line. Null if it is blank.
 */
export function phraseSaid(text: string) {
  const words = text.split(/\s+/).filter((word) => word !== "");
  if (words.length === 0) return null;
  return new RegExp(
    words.map((word) => RegExp.escape(word)).join("\\s+"),
    "giu",
  );
}

/** Matches `text` in a file, or null if it is empty. */
export function phraseInFile(text: string) {
  return text === "" ? null : new RegExp(RegExp.escape(text), "giu");
}

/** The lines of the file `contents`, by number from 0, that have `text`. */
export function hitsInFile(contents: string, text: string): readonly Hit[] {
  const phrase = phraseInFile(text);
  if (!phrase) return [];
  return contents.split("\n").flatMap((line, entry) => {
    const count = line.match(phrase)?.length ?? 0;
    return count > 0 ? [{ entry, count }] : [];
  });
}

/** The place among its entry's of the match that Return goes to `index`th. */
const turned = ({ path }: Find, { count }: Hit, index: number) =>
  path === null ? count - 1 - index : index;

/** The match that Return goes to `index`th. */
function matchAt(find: Find, index: number): Match | null {
  let left = index;
  for (const hit of find.answer?.hits ?? []) {
    if (left < hit.count) {
      return { entry: hit.entry, nth: turned(find, hit, left) };
    }
    left -= hit.count;
  }
  return null;
}

/** How many matches there are, and the place among them of `current`, from 0. */
export function placeIn(find: Find): { index: number | null; total: number } {
  const { answer, current } = find;
  let index: number | null = null;
  let total = 0;
  for (const hit of answer?.hits ?? []) {
    if (hit.entry === current?.entry && current.nth < hit.count) {
      index = total + turned(find, hit, current.nth);
    }
    total += hit.count;
  }
  return { index, total };
}

/** `find` at the match `by` after its current one, around the ends. */
export function stepped(find: Find, by: 1 | -1): Find {
  const { index, total } = placeIn(find);
  if (index === null) return find;
  return { ...find, current: matchAt(find, (index + by + total) % total) };
}

/**
 * `find` once `answer` is in. It stays at its match while the same text is
 * there, and otherwise goes to a conversation's newest or, in a file, to the
 * first from the line `from`.
 */
export function answered(find: Find, answer: FindAnswer, from = 0): Find {
  const next = { ...find, answer };
  if (find.answer?.text === answer.text && placeIn(next).index !== null) {
    return next;
  }
  const before = answer.hits.filter(
    ({ entry }) => find.path !== null && entry < from,
  );
  const skipped = before.reduce((sum, { count }) => sum + count, 0);
  return { ...next, current: matchAt(next, skipped) ?? matchAt(next, 0) };
}

/** What the bar says of the matches, if anything. */
export function countOf(find: Find) {
  const { text, answer } = find;
  if (text.trim() === "" || !answer || answer.text.trim() === "") return "";
  if (answer.error !== null) return "Can’t search";
  const { index, total } = placeIn(find);
  return index === null ? "Not found" : `${index + 1} of ${total}`;
}
