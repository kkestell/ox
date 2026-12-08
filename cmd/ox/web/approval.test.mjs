import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allAnswered,
  answer,
  detail as approvalDetail,
  label as approvalLabel,
  subject as approvalSubject,
  currentAnswered,
  denial,
  firstLine,
  formDraft,
  pick,
  questions,
  response,
  setOther,
  setText,
} from "./src/approval.ts";

const question = (question, multiSelect = false) => ({
  question,
  multiSelect,
  options: [{ label: "A" }, { label: "B" }],
});
const catalog = { server: "ox", names: ["send_message", "create_top_level_session"] };
const label = (request) => approvalLabel(request, catalog);
const subject = (request) => approvalSubject(request, catalog);
const detail = (request) => approvalDetail(request, catalog);
const call = (tool_name, input = {}) => ({ tool_name, input });

test("denial carries a trimmed nonblank reply", () => {
  assert.deepEqual(denial("  try again \n"), { behavior: "deny", message: "try again" });
  assert.deepEqual(denial(" \n"), { behavior: "deny", message: "Denied by user" });
});

test("single select keeps one answer, or Other", () => {
  const q = question("Q");
  const draft = formDraft(1);
  pick(draft, "A", true, q, 0);
  pick(draft, "B", true, q, 0);
  assert.equal(answer(draft, q, 0), "B");
  setOther(draft, true, q, 0);
  assert.equal(answer(draft, q, 0), "");
  setText(draft, " Custom ", q, 0);
  assert.equal(answer(draft, q, 0), "Custom");
  pick(draft, "A", true, q, 0);
  assert.equal(answer(draft, q, 0), "A");
});

test("multi select joins in option order with Other last", () => {
  const q = question("Q", true);
  const draft = formDraft(1);
  pick(draft, "B", true, q, 0);
  pick(draft, "A", true, q, 0);
  setText(draft, " Custom ", q, 0);
  assert.equal(answer(draft, q, 0), "A, B, Custom");
  pick(draft, "A", false, q, 0);
  assert.equal(answer(draft, q, 0), "B, Custom");
  setOther(draft, false, q, 0);
  assert.equal(answer(draft, q, 0), "B");
});

test("Next waits on the shown answer and Submit on all answers", () => {
  const qs = [question("First"), question("Second", true)];
  const draft = formDraft(2);
  assert.equal(currentAnswered(draft, qs), false);
  pick(draft, "A", true, qs[0], 0);
  assert.equal(currentAnswered(draft, qs), true);
  assert.equal(response(draft, {}, qs), undefined);
  draft.page = 1;
  assert.equal(currentAnswered(draft, qs), false);
  pick(draft, "B", true, qs[1], 1);
  assert.equal(allAnswered(draft, qs), true);
  assert.deepEqual(response(draft, { questions: qs, extra: true }, qs), {
    behavior: "allow",
    updatedInput: { questions: qs, extra: true, answers: { First: "A", Second: "B" } },
  });
});

test("a permission card names the tool, summarizes its call and shows detail", () => {
  const bash = call("Bash", { command: "echo hi", description: "Say hi" });
  assert.equal(label(bash), "Bash");
  assert.equal(subject(bash), "Say hi");
  assert.equal(detail(bash), "echo hi");
  for (const tool of ["Bash", "bash", "shell"]) {
    const req = call(tool, { command: "echo hi" });
    assert.equal(label(req), "Bash");
    assert.equal(subject(req), "echo hi");
    assert.equal(detail(req), undefined);
  }
  assert.equal(label(call("read")), "Read");
  assert.equal(label(call("edit")), "Edit");
  assert.equal(label(call("mcp__ox__send_message")), "SendMessage");
  assert.equal(subject(call("mcp__ox__send_message", { to: "x", text: "Hello" })), "Hello");
  assert.equal(subject(call("Odd", { zeta: "z", alpha: "a" })), "a");
  assert.equal(subject(call("Odd", { n: 1 })), "Input");
});

test("a top-level session approval shows the whole request and inherited choices", () => {
  for (const tool of ["mcp__ox__create_top_level_session", "create_top_level_session"]) {
    const chosen = call(tool, {
      title: "Fix it",
      message: "First\nSecond",
      workspace: "/w",
      worktree: false,
      harness: "pi",
      model: "m",
      effort: "high",
    });
    assert.equal(subject(chosen), "Fix it");
    assert.equal(
      detail(chosen),
      "Workspace: /w\nRuns in: workspace directory\nHarness: pi\nModel: m\nEffort: high\n\nFirst\nSecond",
    );
    assert.equal(
      detail(call(tool, { title: "Fix it", message: "Go" })),
      "Workspace: this session's\nRuns in: new worktree\nHarness: this session's\nModel: this session's\nEffort: this session's\n\nGo",
    );
  }
});

test("firstLine trims before and after cutting and is idempotent", () => {
  for (const text of [" ".repeat(120) + "text", "\n  \n  first line \nsecond", "a".repeat(119) + " bccc"]) {
    assert.notEqual(firstLine(text), "");
    assert.equal(firstLine(firstLine(text)), firstLine(text));
  }
  assert.equal(firstLine("a".repeat(119) + " b"), "a".repeat(119));
  assert.equal(subject(call("Bash", { command: "\n  \nfirst\nsecond" })), "first");
});

test("questions parse option details, and malformed questions fall back to the card", () => {
  const input = {
    questions: [
      {
        question: "Which database?",
        header: "Database",
        options: [{ label: "SQLite", description: "Embedded", preview: "SELECT 1;" }],
      },
      { question: "Which extras?", multiSelect: true, options: [{ label: "A" }] },
    ],
  };
  const parsed = questions(call("AskUserQuestion", input));
  assert.deepEqual(
    parsed.map((q) => q.multiSelect),
    [false, true],
  );
  assert.deepEqual(parsed[0], {
    question: "Which database?",
    header: "Database",
    multiSelect: false,
    options: input.questions[0].options,
  });
  assert.equal(questions(call("Bash", input)), undefined);
  for (const bad of [
    {},
    { questions: [] },
    { questions: [{ question: "Q" }] },
    { questions: [{ question: "Q", options: [{}] }] },
  ]) {
    assert.equal(questions(call("AskUserQuestion", bad)), undefined);
  }
});
