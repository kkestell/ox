import { expect, test } from "bun:test";
import type { Usage } from "../../src/shared/urd";
import {
  parseAnswers,
  type ResetAnswer,
  type ResetAnswers,
  resetNotices,
  serializeAnswers,
  settleAnswers,
} from "../../src/web/resets";

const hour = 60 * 60 * 1000;
const expires = 100 * hour;

const usage = (
  certain: boolean,
  deadline: number | null = expires,
  failure: string | null = null,
): Usage => ({
  harness: "claude",
  models: "",
  limits: [],
  resets: {
    subscription: "Claude",
    page: "https://example.com",
    offers: [
      {
        id: "one",
        certain,
        expires: deadline === null ? null : { at: deadline, day: null },
      },
    ],
    failure,
  },
});

const none: ResetAnswers = new Map();
const id = resetNotices([usage(false)], none, 0)[0]!.id;
const said = (answer: ResetAnswer): ResetAnswers => new Map([[id, answer]]);

/** What the user can say of the one reset at `now`, or null if it doesn't show. */
function offered(reading: Usage, now: number, answers = none) {
  const [notice] = resetNotices([reading], answers, now);
  return notice?.kind === "reset" ? notice.answers : null;
}

test("a reset shows until it expires", () => {
  expect(offered(usage(false), 0)).toEqual(["later", "done"]);
  expect(offered(usage(false), expires - 1)).toEqual(["done"]);
  expect(offered(usage(false), expires)).toBeNull();
});

test("a reset put off returns on its last day", () => {
  expect(offered(usage(false), 76 * hour - 1, said("later"))).toBeNull();
  expect(offered(usage(false), 76 * hour, said("later"))).toEqual(["done"]);
});

test("a reset done with stays away", () => {
  expect(offered(usage(false), 99 * hour, said("done"))).toBeNull();
});

test("a reset the account has can only be put off before its last day", () => {
  expect(offered(usage(true), 0)).toEqual(["later"]);
  expect(offered(usage(true), 76 * hour)).toEqual(["done"]);
  expect(offered(usage(true, null), 0)).toEqual(["done"]);
});

test("a subscription without resets shows nothing", () => {
  const reading = { ...usage(false), resets: null };
  expect(resetNotices([reading], none, 0)).toEqual([]);
});

test("a failure shows beside the resets until dismissed, and so does the next", () => {
  const failing = usage(false, expires, "offline");
  const notices = resetNotices([failing], none, 0);
  expect(notices.map(({ kind }) => kind)).toEqual(["reset", "failure"]);
  const dismissed: ResetAnswers = new Map([[notices[1]!.id, "done"]]);
  expect(resetNotices([failing], dismissed, 0)).toHaveLength(1);
  expect(settleAnswers(dismissed, [failing])).toBe(dismissed);
  const settled = settleAnswers(dismissed, [usage(false)]);
  expect(resetNotices([failing], settled, 0)).toHaveLength(2);
});

test("answers outlast a visit", () => {
  const answers = said("later");
  expect(parseAnswers(serializeAnswers(answers))).toEqual(answers);
  expect(parseAnswers(null)).toEqual(none);
});
