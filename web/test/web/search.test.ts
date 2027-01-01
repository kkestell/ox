import { expect, test } from "bun:test";
import { type Draft, groups } from "../../src/web/groups";
import { pieces, places, resultsOf } from "../../src/web/search";
import type { SessionSummary } from "../../src/web/session";

const session = (
  id: string,
  title: string,
  change: Partial<SessionSummary> = {},
) =>
  ({
    id,
    title,
    origin: "/work/app",
    cwd: "/work/app",
    updatedAt: Number(id),
    parent: null,
    label: null,
    archived: false,
    ...change,
  }) as SessionSummary;

const draft = (id: string, text: string) =>
  ({ id, text, cwd: "/work/app", images: [] }) as unknown as Draft;

const passage = (session: string) => ({
  session,
  entry: 3,
  user: false,
  excerpt: "It reconnects.",
});

test("a session shows once, for its title before what it says", () => {
  const listed = groups(
    [
      { path: "/work/app", name: null },
      { path: "/work/site", name: "Website" },
    ],
    [
      session("1", "When the phone reconnects", { archived: true }),
      session("2", "Reconnect a phone", { origin: "/work/site" }),
      session("3", "Phone"),
      session("4", "Reconnect", { parent: "3", label: "Reconnect the phone" }),
    ],
    [draft("a", "Phone\nreconnect"), draft("b", "Can the phone reconnect?")],
  );
  const search = {
    text: " reconnect  PHONE",
    answer: {
      text: "recon",
      passages: [passage("9"), passage("3"), passage("2")],
      error: null,
    },
  };
  const { drafts, titles, conversations } = resultsOf(listed, search);
  expect(drafts.map(({ draft }) => draft.id)).toEqual(["b"]);
  expect(titles.map(({ session, place }) => [session.id, place])).toEqual([
    ["2", "Website"],
    ["1", "app"],
  ]);
  expect(conversations.map(({ passage }) => passage.session)).toEqual(["3"]);
  const nothing = resultsOf(listed, { ...search, text: " " });
  expect(nothing).toEqual({ drafts: [], titles: [], conversations: [] });
});

test("every second piece of a text is a word searched for", () => {
  const words = ["re", "reconnect", "c++"];
  expect(pieces("Reconnect in C++?", words)).toEqual([
    "",
    "Reconnect",
    " in ",
    "C++",
    "?",
  ]);
  expect(pieces("nothing", [])).toEqual(["nothing"]);
  expect(places("a re", words)).toEqual([{ start: 2, end: 4 }]);
  expect(places("a re", [])).toEqual([]);
});
