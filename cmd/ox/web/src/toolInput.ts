// Helpers that read tool calls, for the transcript and approval cards: the
// tool tables of OxKit's Wire.swift.
import { stringify } from "@ungap/raw-json";
import { snapshot } from "solid-js";

// OxTools are Ox's own MCP tools, as harness/list names them. Claude Code and
// Pi name them with the prefix of the MCP server's name, such as
// mcp__ox__send_message, and Ur names them as Ox does.
export type OxTools = { server: string; names: readonly string[] };

// noOxTools names no tool, for the time before the catalog arrives.
export const noOxTools: OxTools = { server: "", names: [] };

// oxName is an Ox tool's name without its prefix, or undefined for any other
// tool.
export function oxName(ox: OxTools, tool: string): string | undefined {
  const prefix = `mcp__${ox.server}__`;
  const name = tool.startsWith(prefix) ? tool.slice(prefix.length) : tool;
  return ox.names.includes(name) ? name : undefined;
}

// Ur's and Pi's tools, shown by the name of Claude Code's matching tool.
const harnessLabels: Record<string, string> = {
  shell: "Bash",
  view_image: "View",
  bash: "Bash",
  read: "Read",
  edit: "Edit",
  write: "Write",
  grep: "Grep",
  find: "Glob",
  ls: "LS",
};

// The input field that summarizes a tool call ahead of the known fields, by
// the tool's name, Ox's tools without their prefix.
const subjectField: Record<string, string> = {
  Bash: "description",
  send_message: "text",
  create_session: "title",
  create_top_level_session: "title",
};

// The fields that summarize other tools, in the order tools list them.
const subjectFields = [
  "command",
  "file_path",
  "path",
  "pattern",
  "url",
  "query",
  "prompt",
  "description",
  "skill",
  "name",
];

// toolLabel is the name a tool call shows: Ur's and Pi's tools by their
// Claude Code names, Ox's tools in PascalCase, and every other tool as it
// arrives.
export function toolLabel(tool: string, ox: OxTools): string {
  if (Object.hasOwn(harnessLabels, tool)) return harnessLabels[tool];
  const name = oxName(ox, tool);
  if (name === undefined) return tool;
  return name
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");
}

// toolSymbols are the symbols of tool calls by their labels.
const toolSymbols = {
  Bash: "terminal",
  Read: "doc.text",
  Edit: "pencil",
  Write: "square.and.pencil",
  Grep: "magnifyingglass",
  Glob: "folder",
  LS: "folder",
  View: "photo",
  WebFetch: "globe",
  WebSearch: "globe",
  Skill: "sparkles",
  AskUserQuestion: "questionmark.bubble",
  TodoWrite: "checklist",
  SendMessage: "paperplane",
  ReadSession: "text.bubble",
  ListSessions: "list.bullet",
  ListModels: "list.bullet",
  CreateSession: "plus.bubble",
  CreateTopLevelSession: "plus.bubble",
  ArchiveSession: "archivebox",
  UnarchiveSession: "archivebox",
} as const;

// toolSymbol is the symbol a tool call's row shows, by the call's label.
export function toolSymbol(tool: string, ox: OxTools) {
  const label = toolLabel(tool, ox);
  return Object.hasOwn(toolSymbols, label) ? toolSymbols[label as keyof typeof toolSymbols] : "wrench.and.screwdriver";
}

// toolSummary is the first nonblank line of what a tool call acts on, cut to
// 120 characters: from the tool's subject field, a known field, or else the
// string fields by name, the first that has one. input holds the call's
// string fields.
export function toolSummary(tool: string, input: Readonly<Record<string, string>>, ox: OxTools): string {
  const name = oxName(ox, tool) ?? tool;
  const first = Object.hasOwn(subjectField, name) ? [subjectField[name]] : [];
  for (const field of [...first, ...subjectFields, ...Object.keys(input).sort()]) {
    if (!Object.hasOwn(input, field)) continue;
    const line = firstLine(input[field]);
    if (line) return line;
  }
  return "";
}

// stringFields is the string fields of a call's input.
export function stringFields(input: unknown): Record<string, string> {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  return Object.fromEntries(
    Object.entries(input).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

// compactInput is what a tool row keeps of a call's string fields, decided
// without the catalog: each field's firstLine, as toolSummary reads it. A call
// that may be send_message, named send_message with or without an
// mcp__<server>__ prefix, keeps `to` and `text` whole, since its row shows its
// recipient and text.
export function compactInput(tool: string, strings: Readonly<Record<string, string>>): Record<string, string> {
  const message = tool === "send_message" || (tool.startsWith("mcp__") && tool.endsWith("__send_message"));
  const compact: Record<string, string> = {};
  for (const [field, value] of Object.entries(strings)) {
    compact[field] = message && (field === "to" || field === "text") ? value : firstLine(value);
  }
  return compact;
}

// toolCommand is a shell call's command, or undefined for any other tool.
// Shell tools are Claude Code's, Ur's, and Pi's own, never Ox's. strings
// holds the call's string fields.
export function toolCommand(tool: string, strings: Readonly<Record<string, string>>): string | undefined {
  const label = Object.hasOwn(harnessLabels, tool) ? harnessLabels[tool] : tool;
  return label === "Bash" && Object.hasOwn(strings, "command") ? strings.command : undefined;
}

const newline = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;
const blank = /^\s*$/;
const edges = /^[\t\p{Zs}]+|[\t\p{Zs}]+$/gu;

// firstLine is the first nonblank line of text, trimmed and cut to 120
// characters. It returns its own result unchanged.
export function firstLine(text: string): string {
  const line = text.split(newline).find((l) => !blank.test(l)) ?? "";
  return cut(line.replace(edges, ""), 120).replace(edges, "");
}

const graphemes = new Intl.Segmenter();

// cut is text's first count characters.
function cut(text: string, count: number): string {
  if (text.length <= count) return text;
  let n = 0;
  for (const { index } of graphemes.segment(text)) {
    if (n++ === count) return text.slice(0, index);
  }
  return text;
}

// Question is one question of an AskUserQuestion call, Claude's payload.
export type Question = {
  question: string;
  header?: string;
  options: { label: string; description?: string; preview?: string }[];
  multiSelect: boolean;
};

// questionsOf is the questions of an AskUserQuestion call, or undefined when
// the input does not have the recorded shape.
export function questionsOf(tool: string, input: Record<string, unknown>): Question[] | undefined {
  if (tool !== "AskUserQuestion" || !Array.isArray(input.questions) || input.questions.length === 0) return undefined;
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const questions: Question[] = [];
  for (const q of input.questions) {
    if (!q || typeof q.question !== "string" || !Array.isArray(q.options)) return undefined;
    const options: Question["options"] = [];
    for (const o of q.options) {
      if (!o || typeof o.label !== "string") return undefined;
      options.push({ label: o.label, description: str(o.description), preview: str(o.preview) });
    }
    questions.push({ question: q.question, header: str(q.header), options, multiSelect: q.multiSelect === true });
  }
  return questions;
}

// Raw JSON numbers must reach the serializer outside the store's proxy.
export const toolInputJSON = (input: Record<string, unknown>) => stringify(snapshot(input), null, 2);
