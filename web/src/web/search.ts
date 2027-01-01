// Searching the sessions: what matches, and where its words are. oxd searches
// the conversations; titles and drafts are the page's own. No DOM here.

import {
  type Draft,
  draftTitle,
  type Group,
  sessionTitle,
  type SessionNode,
} from "./groups";
import type { Passage, SessionId, SessionSummary } from "./session";

/** What the user searches for. */
export type Search = {
  text: string;
  /** What oxd answered last, which can be for a `text` from before. */
  answer: {
    text: string;
    passages: readonly Passage[];
    /** Why it has none, if it could not search. */
    error: string | null;
  } | null;
  /** Whether the first result opens once oxd answers. */
  entered: boolean;
};

/** The entry a search led to, which its session's transcript shows. */
export type Found = {
  session: SessionId;
  /** The entry's ID. */
  entry: number;
  /** What to highlight in it. */
  words: readonly string[];
};

/** What a search finds. A session shows once: for its title, or what it says. */
export type Results = {
  /** Newest first in each workspace. */
  drafts: { draft: Draft; place: string }[];
  /** Newest first. */
  titles: { session: SessionSummary; place: string }[];
  /** Newest session first. */
  conversations: {
    session: SessionSummary;
    place: string;
    passage: Passage;
  }[];
};

/** Whether oxd has answered for what the user typed. */
export function isAnswered({ text, answer }: Search) {
  return answer?.text === text.trim();
}

/** The words in what the user typed. */
export function wordsOf(text: string) {
  return text.split(/\s+/).filter((word) => word !== "");
}

/** Matches any of `words`, of which there is at least one, as oxd does. */
function anyOf(words: readonly string[]) {
  // The longest first, so a word within another doesn't cut it short.
  const longest = words.toSorted((a, b) => b.length - a.length);
  const pattern = longest.map((word) => RegExp.escape(word)).join("|");
  return new RegExp(`(${pattern})`, "giu");
}

/** `text` cut up at `words`: every second piece is one of them. */
export function pieces(text: string, words: readonly string[]) {
  return words.length === 0 ? [text] : text.split(anyOf(words));
}

/** Where `words` are in `text`, in order. */
export function places(text: string, words: readonly string[]) {
  if (words.length === 0) return [];
  return [...text.matchAll(anyOf(words))].map(({ 0: word, index }) => ({
    start: index,
    end: index + word.length,
  }));
}

/** What `search` finds in `groups`. */
export function resultsOf(
  groups: readonly Group[],
  { text, answer }: Pick<Search, "text" | "answer">,
): Results {
  const words = wordsOf(text);
  const matches = (title: string) =>
    words.length > 0 && words.every((word) => anyOf([word]).test(title));
  const placed = groups.flatMap(({ name: place, sessions, archived }) =>
    [...sessions, ...archived].map(({ session }: SessionNode) => ({
      session,
      place,
    })),
  );
  const titles = placed
    .filter(({ session }) => matches(sessionTitle(session)))
    .toSorted((a, b) => b.session.updatedAt - a.session.updatedAt);
  const titled = new Set(titles.map(({ session }) => session.id));
  const others = new Map(
    placed
      .filter(({ session }) => !titled.has(session.id))
      .map((each) => [each.session.id, each]),
  );
  const passages = words.length > 0 ? (answer?.passages ?? []) : [];
  return {
    drafts: groups.flatMap(({ name: place, drafts }) =>
      drafts
        .filter((draft) => matches(draftTitle(draft)))
        .map((draft) => ({ draft, place })),
    ),
    titles,
    conversations: passages.flatMap((passage) => {
      const found = others.get(passage.session);
      return found ? [{ ...found, passage }] : [];
    }),
  };
}
