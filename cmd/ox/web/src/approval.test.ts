import { rawJSON } from "@ungap/raw-json";
import { expect, it } from "vitest";
import {
  allow,
  approvalCard,
  chooseOther,
  decline,
  denial,
  nextQuestion,
  permissionDetails,
  permissionKey,
  pick,
  pickDigit,
  previousQuestion,
  questionDraft,
  questionMarks,
  questionResponse,
  questionStep,
} from "./approval.ts";

const request = (tool_name: string, input: unknown) =>
  approvalCard({ request_id: "r", request: { tool_name, input, tool_use_id: "t" } });
const first = {
  question: "Which database?",
  header: "Database",
  options: [{ label: "SQLite", description: "Embedded", preview: "SELECT 1" }, { label: "Postgres" }],
};
const second = {
  question: "Which extras?",
  multiSelect: true,
  options: [{ label: "Cache" }, { label: "Search" }, { label: "Queue" }],
};

it.each(["Bash", "shell", "bash"])("shows every shell argument and echoes original %s input", (name) => {
  const input = {
    command: "echo first\necho second",
    description: "Inspect",
    background: true,
    size: rawJSON("12345678901234567890"),
  };
  const card = request(name, input);
  if (card.kind !== "permission") throw Error("not a permission");
  expect(card.tool_use_id).toBe("t");
  expect(permissionDetails(card)).toEqual({
    title: "Run a command?",
    summary: "Inspect",
    command: input.command,
    fields: [
      { key: "background", label: "Background", value: "Yes" },
      { key: "size", label: "Size", value: "12345678901234567890" },
    ],
  });
  expect(allow(card)).toEqual({ behavior: "allow", updatedInput: input });
  expect((allow(card) as { updatedInput: unknown }).updatedInput).toBe(input);
});

it("shows full non-shell arguments and denies with typed or default text", () => {
  const input = { path: "notes", edits: [{ before: "a", after: "b" }] };
  const card = request("edit", input);
  if (card.kind !== "permission") throw Error("not a permission");
  expect(permissionDetails(card)).toEqual({
    title: "Allow Edit?",
    summary: undefined,
    command: undefined,
    fields: [
      { key: "path", label: "Path", value: "notes" },
      {
        key: "edits",
        label: "Edits",
        value: [
          {
            key: "0",
            label: "1",
            value: [
              { key: "before", label: "Before", value: "a" },
              { key: "after", label: "After", value: "b" },
            ],
          },
        ],
      },
    ],
  });
  expect(denial("  ")).toEqual({ behavior: "deny", message: "Denied by user" });
  expect(denial("  use another file  ")).toEqual({ behavior: "deny", message: "use another file" });
  expect(decline).toEqual({ behavior: "deny", message: "User declined to answer" });
});

it("displays empty values, false, exact text, and other parameter names", () => {
  const input = {
    command: "pwd",
    description: false,
    file_path: "dir/file",
    maxLength: 0,
    fileURL: "https://example.com",
    text: "line one\n  line two",
    empty: "",
    list: [],
    object: {},
    optional: null,
  };
  const card = request("mcp__ox__shell", input);
  if (card.kind !== "permission") throw Error("not a permission");
  expect(permissionDetails(card).fields.map(({ label, value }) => [label, value])).toEqual([
    ["Description", "No"],
    ["File path", "dir/file"],
    ["Max length", "0"],
    ["File URL", "https://example.com"],
    ["Text", "line one\n  line two"],
    ["Empty", "Empty text"],
    ["List", "Empty list"],
    ["Object", "Empty object"],
    ["Optional", "None"],
  ]);
  expect(allow(card)).toEqual({ behavior: "allow", updatedInput: input });
});

it.each(["1", "2", "3"])("only answers %s outside a field with an empty reply", (digit) => {
  expect(permissionKey(digit, "", false)).toBe(digit === "1" ? "allow" : digit === "2" ? "deny" : undefined);
  expect(permissionKey(digit, "", true)).toBeUndefined();
  expect(permissionKey(digit, " ", false)).toBeUndefined();
});

it.each([
  null,
  [],
  {},
  { tool_name: " ", input: {} },
  { tool_name: "Read", input: [] },
  { tool_name: "Read", input: rawJSON("9007199254740993") },
  { tool_name: "Bash", input: {} },
  { subtype: "other", tool_name: "Read", input: {} },
])("rejects unsupported request %j", (value) => {
  expect(approvalCard({ request_id: "r", request: value }).kind).toBe("unsupported");
});

it.each([
  {},
  { questions: [] },
  { questions: [null] },
  { questions: [first, first] },
  { questions: [{ ...first, question: "  " }] },
  { questions: [{ ...first, header: 3 }] },
  { questions: [{ ...first, multiSelect: "yes" }] },
  { questions: [{ ...first, options: [{ label: " " }] }] },
  { questions: [{ ...first, options: [first.options[0], first.options[0]] }] },
  { questions: [{ ...first, options: [{ label: "a", preview: [] }] }] },
  { questions: [{ ...first, options: [{ label: "a", description: false }] }] },
])("never treats malformed questions as permission %j", (input) => {
  expect(request("AskUserQuestion", input).kind).toBe("unsupported");
});

it("keeps single and multiple choices across steps and submits only complete answers in option order", () => {
  const input = { questions: [first, second], extra: 42 };
  const card = request("AskUserQuestion", input);
  if (card.kind !== "question") throw Error("not a question");
  const [q1, q2] = card.questions;
  expect(q1.multiSelect).toBe(false);
  let draft = questionDraft(card);
  expect(questionStep(draft, card)).toEqual({ last: false, paged: true, back: false, enabled: false });
  expect(nextQuestion(draft, card)).toBe(draft);
  expect(questionMarks(draft, card)).toEqual([false, false]);
  expect(pickDigit(draft, card, "3")).toBe("other");
  for (const key of ["0", "4", "10", "Enter"]) expect(pickDigit(draft, card, key)).toBeUndefined();
  const firstPick = pickDigit(draft, card, "1");
  if (!firstPick || firstPick === "other") throw Error("expected an option");
  draft = firstPick;
  expect(questionMarks(draft, card)).toEqual([true, false]);
  expect(draft.page).toBe(1);
  draft = pick(draft, q2, "Search", true);
  draft = previousQuestion(draft);
  expect(draft.answers[0].labels).toEqual(["SQLite"]);
  draft = chooseOther(draft, q1, "local");
  expect(draft.answers[0]).toEqual({ labels: [], other: true, text: "local" });
  draft = chooseOther(draft, q1, "  ");
  expect(draft.answers[0].other).toBe(false);
  expect(questionMarks(draft, card)).toEqual([false, true]);
  expect(questionStep(draft, card).enabled).toBe(false);
  expect(draft.answers[0].labels).toEqual([]);
  draft = chooseOther(draft, q1, "local");
  draft = pick(draft, q1, "Postgres", true);
  expect(draft.answers[0]).toEqual({ labels: ["Postgres"], other: false, text: "" });
  draft = chooseOther(draft, q1, "  custom  ");
  draft = nextQuestion(draft, card);
  expect(draft.answers[1].labels).toEqual(["Search"]);
  const toggle = pickDigit(draft, card, "2");
  if (!toggle || toggle === "other") throw Error("expected an option");
  expect(toggle.page).toBe(1);
  draft = chooseOther(toggle, q2, " ");
  expect(questionStep(draft, card).enabled).toBe(false);
  expect(questionResponse(draft, card)).toBeUndefined();
  draft = pick(draft, q2, "Queue", true);
  draft = pick(draft, q2, "Search", true);
  draft = pick(draft, q2, "Cache", true);
  draft = pick(draft, q2, "Queue", false);
  draft = chooseOther(draft, q2, "  Metrics  ");
  expect(questionMarks(draft, card)).toEqual([true, true]);
  const single = { ...card, questions: [q1] };
  expect(pickDigit(questionDraft(single), single, "2")).toMatchObject({ page: 0, answers: [{ labels: ["Postgres"] }] });
  expect(questionStep(draft, card)).toEqual({ last: true, paged: true, back: true, enabled: true });
  expect(questionResponse(draft, card)).toEqual({
    behavior: "allow",
    updatedInput: { ...input, answers: { [first.question]: "custom", [second.question]: "Cache, Search, Metrics" } },
  });
  for (const remove of ["", false] as const) {
    const removed = chooseOther(draft, q2, remove);
    expect(removed.answers[1]).toEqual({ labels: ["Search", "Cache"], other: false, text: "" });
    expect(questionResponse(removed, card)).toEqual({
      behavior: "allow",
      updatedInput: { ...input, answers: { [first.question]: "custom", [second.question]: "Cache, Search" } },
    });
  }
});
