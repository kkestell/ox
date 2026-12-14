import {
  Archive,
  FileText,
  Folder,
  Globe,
  Image,
  List,
  ListChecks,
  type LucideIcon,
  MessageCircleQuestion,
  MessageSquarePlus,
  MessageSquareText,
  Pencil,
  Reply,
  Search,
  Send,
  Sparkles,
  Square,
  SquarePen,
  SquareTerminal,
  Wrench,
} from "lucide-react";
import { relativePath } from "./files.ts";
import type { Catalog } from "./protocol.ts";

type Message =
  | { readonly kind: "send"; readonly to: string; readonly text: string }
  | { readonly kind: "create"; readonly name: string; readonly text: string };

export type ToolInput = {
  readonly name: string;
  readonly candidates: Readonly<Record<string, string>>;
  readonly command?: string;
  readonly message?: Message;
};

const aliases: Readonly<Record<string, string>> = {
  shell: "Bash",
  bash: "Bash",
  read: "Read",
  edit: "Edit",
  write: "Write",
  grep: "Grep",
  find: "Glob",
  ls: "LS",
  view_image: "View",
  read_file: "Read",
  write_file: "Write",
  edit_file: "Edit",
  search_web: "WebSearch",
};
const icons: Readonly<Record<string, LucideIcon>> = {
  Bash: SquareTerminal,
  Shell: SquareTerminal,
  ShellProcess: SquareTerminal,
  Read: FileText,
  Edit: Pencil,
  Write: SquarePen,
  Grep: Search,
  Glob: Folder,
  LS: Folder,
  View: Image,
  WebFetch: Globe,
  WebSearch: Globe,
  Skill: Sparkles,
  AskUserQuestion: MessageCircleQuestion,
  TodoWrite: ListChecks,
  SendMessage: Send,
  InterruptSession: Square,
  ReportToParent: Reply,
  ReadSession: MessageSquareText,
  ListSessions: List,
  ListModels: List,
  CreateSession: MessageSquarePlus,
  CreateTopLevelSession: MessageSquarePlus,
  ArchiveSession: Archive,
  UnarchiveSession: Archive,
};
const fields = [
  "command",
  "file_path",
  "pattern",
  "path",
  "Path",
  "url",
  "query",
  "prompt",
  "description",
  "skill",
  "name",
];
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function isShell(name: string): boolean {
  return name === "mcp__ox__shell" || name === "Bash" || name === "shell" || name === "bash";
}

const line = (value: string) => value.split(/\r\n|[\r\n]/, 1)[0].trim();
const pathField = (key: string) => key === "file_path" || key === "path" || key === "Path";

function cap(text: string): string {
  let count = 0;
  for (const { index } of segmenter.segment(text)) {
    if (count++ === 120) return text.slice(0, index);
  }
  return text;
}

export function firstLine(value: string): string {
  return cap(line(value));
}

export type Summary = { kind: "text"; text: string } | { kind: "path"; folder: string; name: string };

export function summaryText(summary: Summary): string {
  return summary.kind === "text" ? summary.text : summary.folder + summary.name;
}

function summarize(key: string, value: string, directory?: string): Summary {
  if (!pathField(key)) return { kind: "text", text: value };
  const path = cap(relativePath(value, directory));
  const split = path.replace(/\/+$/, "").lastIndexOf("/") + 1;
  return { kind: "path", folder: path.slice(0, split), name: path.slice(split) };
}

function qualification(name: string) {
  const qualified = /^mcp__(.+?)__(.+)$/.exec(name);
  return { server: qualified?.[1], leaf: qualified?.[2] ?? name };
}

function nonblank(value: unknown): value is string {
  return typeof value === "string" && !!value.trim();
}

function messageInput(name: string, input: Record<string, unknown>): Message | undefined {
  const { leaf } = qualification(name);
  if (leaf === "send_message" && nonblank(input.to) && nonblank(input.text))
    return { kind: "send", to: input.to, text: input.text };
  if (leaf === "create_session" && nonblank(input.name) && nonblank(input.message))
    return { kind: "create", name: input.name, text: input.message };
  return undefined;
}

export function toolInput(name: string, input: Record<string, unknown>): ToolInput {
  const candidates = Object.fromEntries(
    Object.keys(input)
      .sort()
      .flatMap((key) => {
        const value = input[key];
        // Paths are capped after removing the session directory.
        const summary = typeof value === "string" ? (pathField(key) ? line(value) : firstLine(value)) : "";
        return summary ? [[key, summary]] : [];
      }),
  );
  const command = isShell(name) && typeof input.command === "string" ? input.command : undefined;
  return { name, candidates, command, message: messageInput(name, input) };
}

export function presentTool(input: ToolInput, catalog?: Catalog["ox_tools"], directory?: string) {
  const { name, candidates } = input;
  const { server, leaf } = qualification(name);
  const ox = catalog?.names.includes(leaf) && (!server || server === catalog.server);
  const iconKey = ox
    ? leaf
        .split("_")
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join("")
    : !server && Object.hasOwn(aliases, name)
      ? aliases[name]
      : leaf;
  const label = ox ? leaf.charAt(0).toUpperCase() + leaf.slice(1).replaceAll("_", " ") : iconKey;
  const specific = isShell(name)
    ? "description"
    : ox && leaf === "send_message"
      ? "text"
      : ox && leaf === "create_session"
        ? "title"
        : undefined;
  const order = [...(specific ? [specific] : []), ...fields, ...Object.keys(candidates).sort()];
  const summary = order.find((key) => Object.hasOwn(candidates, key));
  return {
    label,
    icon: Object.hasOwn(icons, iconKey) ? icons[iconKey] : Wrench,
    summary: summary ? summarize(summary, candidates[summary], directory) : undefined,
    message: ox ? input.message : undefined,
    oxShell: ox === true && leaf === "shell",
  };
}
