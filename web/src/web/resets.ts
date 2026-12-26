// The resets of the user's subscriptions that they have to claim before those
// expire, and which of them this browser still shows. No DOM here, so tests
// run it under Bun.

import type { Usage } from "../shared/urd";

/** `later` shows a reset again on its last day. */
export type ResetAnswer = "later" | "done";

/** What the user said of each notice, by its ID. */
export type ResetAnswers = ReadonlyMap<string, ResetAnswer>;

export type ResetNotice = {
  id: string;
  /** The subscription's name. */
  subscription: string;
  /** Where the user sees and claims its resets. */
  page: string;
} & (
  | {
      kind: "reset";
      /** Whether the user's account is known to have it. */
      certain: boolean;
      /** In milliseconds since the Unix epoch, or null if not known. */
      expires: number | null;
      /** What the user can say of it. */
      answers: readonly ResetAnswer[];
    }
  /** There may be resets that Ur can't find out about. */
  | { kind: "failure"; reason: string }
);

const day = 24 * 60 * 60 * 1000;

function failureId({ harness, models }: Usage) {
  return JSON.stringify([harness, models]);
}

/** What to tell the user of the resets in `usage` at `now`. */
export function resetNotices(
  usage: readonly Usage[],
  answers: ResetAnswers,
  now: number,
): ResetNotice[] {
  return usage.flatMap((reading) => {
    const { harness, models, resets } = reading;
    if (resets === null) return [];
    const { subscription, page, offers, failure } = resets;
    const notices: ResetNotice[] = [];
    for (const { id: reset, certain, expires } of offers) {
      const id = JSON.stringify([harness, models, reset]);
      const left = expires === null ? null : expires - now;
      if (left !== null && left <= 0) continue;
      const early = left !== null && left > day;
      const answer = answers.get(id);
      if (answer === "done" || (answer === "later" && early)) continue;
      notices.push({
        id,
        subscription,
        page,
        kind: "reset",
        certain,
        expires,
        // One the account is known to have goes away once claimed.
        answers: early ? (certain ? ["later"] : ["later", "done"]) : ["done"],
      });
    }
    const id = failureId(reading);
    if (failure !== null && !answers.has(id)) {
      notices.push({
        id,
        subscription,
        page,
        kind: "failure",
        reason: failure,
      });
    }
    return notices;
  });
}

/** `answers` without those on failures that are over, so the next one shows. */
export function settleAnswers(answers: ResetAnswers, usage: readonly Usage[]) {
  const over = usage
    .filter(({ resets }) => resets?.failure === null)
    .map(failureId)
    .filter((id) => answers.has(id));
  if (over.length === 0) return answers;
  const left = new Map(answers);
  for (const id of over) left.delete(id);
  return left;
}

/** The answers that `text`, from `serializeAnswers`, holds, or none without it. */
export function parseAnswers(text: string | null): ResetAnswers {
  return new Map(JSON.parse(text ?? "[]") as [string, ResetAnswer][]);
}

export function serializeAnswers(answers: ResetAnswers) {
  return JSON.stringify([...answers]);
}
