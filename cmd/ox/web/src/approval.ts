// An approval's card: what it shows of the call, and its unsent answer. The
// port of OxKit's ApprovalDraft.swift and the Approval part of ToolInput.swift.
import type { ApprovalRequest, ApprovalResponse } from "./protocol";

import {
  firstLine,
  type OxTools,
  oxName,
  type Question,
  questionsOf,
  stringFields,
  toolCommand,
  toolLabel,
  toolSummary,
} from "./toolInput.ts";

export type { Question } from "./toolInput.ts";
export { firstLine } from "./toolInput.ts";

export const label = (request: ApprovalRequest, ox: OxTools) => toolLabel(request.tool_name, ox);
export const subject = (request: ApprovalRequest, ox: OxTools) =>
  toolSummary(request.tool_name, stringFields(request.input), ox) || "Input";

// detail is what the call does beyond its subject, and undefined when the
// subject says it all: a shell call's whole command when the subject is
// something else, such as its description, and a create_top_level_session
// call's whole request, with the choices it leaves to the calling session
// named as such.
export function detail(request: ApprovalRequest, ox: OxTools): string | undefined {
  const { input } = request;
  if (oxName(ox, request.tool_name) === "create_top_level_session") {
    const string = (key: string) => (typeof input[key] === "string" && input[key] !== "" ? input[key] : undefined);
    return [
      `Workspace: ${string("workspace") ?? "this session's"}`,
      `Runs in: ${input.worktree === false ? "workspace directory" : "new worktree"}`,
      `Harness: ${string("harness") ?? "this session's"}`,
      `Model: ${string("model") ?? "this session's"}`,
      `Effort: ${string("effort") ?? "this session's"}`,
      "",
      string("message") ?? "",
    ].join("\n");
  }
  const shell = toolCommand(request.tool_name, stringFields(request.input));
  return shell === undefined || firstLine(shell) === subject(request, ox) ? undefined : shell;
}

export const questions = (request: ApprovalRequest) => questionsOf(request.tool_name, request.input);

// QuestionAnswer is what the user picked for one question: option labels, and
// Other with its text.
export type QuestionAnswer = { labels: string[]; other: boolean; text: string };

// FormDraft is the unsent answers to an AskUserQuestion form, and the question
// shown. Its functions change it in place, so they write through a store's
// draft as well as a plain value.
export type FormDraft = { page: number; answers: QuestionAnswer[] };

export const formDraft = (questions: number): FormDraft => ({
  page: 0,
  answers: Array.from({ length: questions }, () => ({ labels: [], other: false, text: "" })),
});

// answer is the answer to a question, or "" when it is unanswered.
export function answer(draft: FormDraft, question: Question, index: number): string {
  const a = draft.answers[index];
  const typed = a.other ? a.text.trim() : "";
  if (!question.multiSelect) return typed || (a.labels[0] ?? "");
  const chosen = question.options.map((o) => o.label).filter((l) => a.labels.includes(l));
  return (typed ? [...chosen, typed] : chosen).join(", ");
}

export const currentAnswered = (draft: FormDraft, qs: Question[]) => answer(draft, qs[draft.page], draft.page) !== "";

export const allAnswered = (draft: FormDraft, qs: Question[]) => qs.every((q, i) => answer(draft, q, i) !== "");

// pick sets an option on or off. A single-select question keeps one answer:
// an option or Other.
export function pick(draft: FormDraft, label: string, on: boolean, question: Question, index: number) {
  const a = draft.answers[index];
  if (!question.multiSelect) {
    a.labels = [label];
    a.other = false;
  } else if (on) {
    if (!a.labels.includes(label)) a.labels.push(label);
  } else {
    a.labels = a.labels.filter((l) => l !== label);
  }
}

export function setOther(draft: FormDraft, on: boolean, question: Question, index: number) {
  draft.answers[index].other = on;
  if (!question.multiSelect) draft.answers[index].labels = [];
}

// setText types the Other text, which chooses Other.
export function setText(draft: FormDraft, text: string, question: Question, index: number) {
  draft.answers[index].text = text;
  setOther(draft, true, question, index);
}

// response allows with the original input plus the answers by question text,
// or is undefined until every question is answered.
export function response(
  draft: FormDraft,
  input: Record<string, unknown>,
  qs: Question[],
): ApprovalResponse | undefined {
  if (!allAnswered(draft, qs)) return undefined;
  const answers = Object.fromEntries(qs.map((q, i) => [q.question, answer(draft, q, i)]));
  return { behavior: "allow", updatedInput: { ...input, answers } };
}

export const decline: ApprovalResponse = { behavior: "deny", message: "User declined to answer" };

// replied is whether a permission card's reply holds more than whitespace.
export const replied = (reply: string) => reply.trim() !== "";

// denial denies with the reply, or with a stock message when none is typed.
export const denial = (reply: string): ApprovalResponse => ({
  behavior: "deny",
  message: replied(reply) ? reply.trim() : "Denied by user",
});
