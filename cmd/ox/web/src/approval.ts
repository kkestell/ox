import { isRawJSON, stringify } from "@ungap/raw-json";
import type { Approval, ApprovalResponse, Catalog } from "./protocol.ts";
import { isShell, presentTool, toolInput } from "./toolInput.ts";

type ObjectInput = Record<string, unknown>;
type Option = { label: string; description?: string; preview?: string };
export type Question = { question: string; header?: string; multiSelect: boolean; options: Option[] };
type Request = { request_id: string; tool_use_id?: string };
type Permission = Request & { kind: "permission"; tool_name: string; input: ObjectInput };
export type Questionnaire = Request & { kind: "question"; input: ObjectInput; questions: Question[] };
export type ApprovalCard = Permission | Questionnaire | (Request & { kind: "unsupported" });

function object(value: unknown): value is ObjectInput {
  return value !== null && typeof value === "object" && !Array.isArray(value) && !isRawJSON(value);
}
function nonblank(value: unknown): value is string {
  return typeof value === "string" && !!value.trim();
}
function optionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}
export function linkedTool(request: unknown): string | undefined {
  return object(request) && typeof request.tool_use_id === "string" ? request.tool_use_id : undefined;
}

function questionsOf(input: ObjectInput): Question[] | undefined {
  if (!Array.isArray(input.questions) || !input.questions.length) return;
  const questions: Question[] = [];
  const texts = new Set<string>();
  for (const raw of input.questions) {
    if (
      !object(raw) ||
      !nonblank(raw.question) ||
      texts.has(raw.question) ||
      !optionalString(raw.header) ||
      (raw.multiSelect !== undefined && typeof raw.multiSelect !== "boolean") ||
      !Array.isArray(raw.options) ||
      !raw.options.length
    )
      return;
    const options: Option[] = [];
    const labels = new Set<string>();
    for (const option of raw.options) {
      if (
        !object(option) ||
        !nonblank(option.label) ||
        labels.has(option.label) ||
        !optionalString(option.description) ||
        !optionalString(option.preview)
      )
        return;
      labels.add(option.label);
      options.push({ label: option.label, description: option.description, preview: option.preview });
    }
    texts.add(raw.question);
    questions.push({ question: raw.question, header: raw.header, multiSelect: raw.multiSelect === true, options });
  }
  return questions;
}

export function approvalCard({ request_id, request }: Approval): ApprovalCard {
  const base = { request_id, tool_use_id: linkedTool(request) };
  const unsupported = { ...base, kind: "unsupported" } as const;
  if (
    !object(request) ||
    (request.subtype !== undefined && request.subtype !== "can_use_tool") ||
    !nonblank(request.tool_name) ||
    !object(request.input)
  )
    return unsupported;
  const { tool_name, input } = request;
  if (tool_name === "AskUserQuestion") {
    const questions = questionsOf(input);
    return questions ? { ...base, kind: "question", input, questions } : unsupported;
  }
  if (isShell(tool_name) && !nonblank(input.command)) return unsupported;
  return { ...base, kind: "permission", tool_name, input };
}

export type PermissionField = { key: string; label: string; value: string | PermissionField[] };

function fieldLabel(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])(?![A-Z])/g, (_, before: string, word: string) => `${before} ${word.toLowerCase()}`)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ");
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "(Empty key)";
}

function fieldValue(value: unknown): PermissionField["value"] {
  if (Array.isArray(value))
    return value.length
      ? value.map((item, index) => ({ key: String(index), label: String(index + 1), value: fieldValue(item) }))
      : "Empty list";
  if (object(value)) return Object.keys(value).length ? permissionFields(value) : "Empty object";
  if (value === null) return "None";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string") return value || "Empty text";
  // Keep the exact number supplied in an approval, including lossless numeric tokens.
  return stringify(value);
}

function permissionFields(input: ObjectInput): PermissionField[] {
  return Object.entries(input).map(([key, value]) => ({ key, label: fieldLabel(key), value: fieldValue(value) }));
}

export function permissionDetails(card: Permission, catalog?: Catalog["ox_tools"]) {
  const parsed = toolInput(card.tool_name, card.input);
  if (parsed.command !== undefined) {
    const { command: _, description, ...rest } = card.input;
    const summary = typeof description === "string" ? description : undefined;
    return {
      title: "Run a command?",
      summary,
      command: parsed.command,
      fields: permissionFields(summary === undefined && description !== undefined ? { description, ...rest } : rest),
    };
  }
  const { label } = presentTool(parsed, catalog);
  return { title: `Allow ${label}?`, summary: undefined, command: undefined, fields: permissionFields(card.input) };
}

export function permissionKey(digit: string, reply: string, inField: boolean) {
  if (inField || reply) return;
  if (digit === "1") return "allow";
  return digit === "2" ? "deny" : undefined;
}

export const allow = (card: Permission): ApprovalResponse => ({ behavior: "allow", updatedInput: card.input });
export const denial = (reply: string): ApprovalResponse => ({
  behavior: "deny",
  message: reply.trim() || "Denied by user",
});
export const decline: ApprovalResponse = { behavior: "deny", message: "User declined to answer" };

type Answer = { labels: readonly string[]; other: boolean; text: string };
export type QuestionDraft = { page: number; answers: readonly Answer[] };
export const questionDraft = (card: Questionnaire): QuestionDraft => ({
  page: 0,
  answers: card.questions.map(() => ({ labels: [], other: false, text: "" })),
});
function edit(draft: QuestionDraft, change: (answer: Answer) => Answer): QuestionDraft {
  return { ...draft, answers: draft.answers.with(draft.page, change(draft.answers[draft.page])) };
}
export function pick(draft: QuestionDraft, question: Question, label: string, checked: boolean): QuestionDraft {
  return edit(draft, (a) =>
    question.multiSelect
      ? { ...a, labels: checked ? [...new Set([...a.labels, label])] : a.labels.filter((l) => l !== label) }
      : { labels: [label], other: false, text: "" },
  );
}
export function chooseOther(draft: QuestionDraft, question: Question, value: boolean | string): QuestionDraft {
  const other = typeof value === "string" ? !!value.trim() : value;
  return edit(draft, (a) => ({
    labels: other && !question.multiSelect ? [] : a.labels,
    other,
    text: typeof value === "string" ? value : "",
  }));
}
export function pickDigit(
  draft: QuestionDraft,
  card: Questionnaire,
  digit: string,
): QuestionDraft | "other" | undefined {
  if (!/^[1-9]$/.test(digit)) return;
  const q = card.questions[draft.page];
  const index = Number(digit) - 1;
  if (index === q.options.length) return "other";
  const option = q.options[index];
  if (!option) return;
  const picked = pick(draft, q, option.label, !draft.answers[draft.page].labels.includes(option.label));
  return q.multiSelect ? picked : nextQuestion(picked, card);
}
function answer(question: Question, a: Answer): string {
  const chosen = question.options.filter((option) => a.labels.includes(option.label)).map((option) => option.label);
  const typed = a.other ? a.text.trim() : "";
  return (typed ? [...chosen, typed] : chosen).join(", ");
}
export function questionMarks(draft: QuestionDraft, card: Questionnaire) {
  return card.questions.map((q, i) => !!answer(q, draft.answers[i]));
}
export function questionResponse(draft: QuestionDraft, card: Questionnaire): ApprovalResponse | undefined {
  const answers = card.questions.map((q, i) => [q.question, answer(q, draft.answers[i])] as const);
  if (answers.some(([, value]) => !value)) return;
  return { behavior: "allow", updatedInput: { ...card.input, answers: Object.fromEntries(answers) } };
}
export function questionStep(draft: QuestionDraft, card: Questionnaire) {
  const last = draft.page === card.questions.length - 1;
  return {
    last,
    // A lone question has nowhere to go back to and no position to show.
    paged: card.questions.length > 1,
    back: draft.page > 0,
    enabled: last ? !!questionResponse(draft, card) : !!answer(card.questions[draft.page], draft.answers[draft.page]),
  };
}
export function nextQuestion(draft: QuestionDraft, card: Questionnaire): QuestionDraft {
  const step = questionStep(draft, card);
  return step.enabled && !step.last ? { ...draft, page: draft.page + 1 } : draft;
}
export function previousQuestion(draft: QuestionDraft): QuestionDraft {
  return draft.page > 0 ? { ...draft, page: draft.page - 1 } : draft;
}
