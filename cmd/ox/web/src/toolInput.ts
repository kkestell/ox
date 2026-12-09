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
  Search,
  Send,
  Sparkles,
  SquarePen,
  Terminal,
  Wrench,
} from "lucide-react";
import type { Catalog } from "./protocol.ts";

export type ToolInput = {
  readonly name: string;
  readonly candidates: Readonly<Record<string, string>>;
  readonly command?: string;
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
};
const icons: Readonly<Record<string, LucideIcon>> = {
  Bash: Terminal,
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
  ReadSession: MessageSquareText,
  ListSessions: List,
  ListModels: List,
  CreateSession: MessageSquarePlus,
  CreateTopLevelSession: MessageSquarePlus,
  ArchiveSession: Archive,
  UnarchiveSession: Archive,
};
const fields = ["command", "file_path", "path", "pattern", "url", "query", "prompt", "description", "skill", "name"];
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function isShell(name: string): boolean {
  return name === "Bash" || name === "shell" || name === "bash";
}

function firstLine(value: string): string {
  const line = value.split(/\r\n|[\r\n]/, 1)[0].trim();
  let count = 0;
  for (const { index } of segmenter.segment(line)) {
    if (count++ === 120) return line.slice(0, index);
  }
  return line;
}

export function toolInput(name: string, input: Record<string, unknown>): ToolInput {
  const candidates = Object.fromEntries(
    Object.keys(input)
      .sort()
      .flatMap((key) => {
        const value = input[key];
        const summary = typeof value === "string" ? firstLine(value) : "";
        return summary ? [[key, summary]] : [];
      }),
  );
  const command = isShell(name) && typeof input.command === "string" ? input.command : undefined;
  return { name, candidates, command };
}

export function presentTool(input: ToolInput, catalog?: Catalog["ox_tools"]) {
  const { name, candidates } = input;
  const qualified = /^mcp__(.+?)__(.+)$/.exec(name);
  const leaf = qualified?.[2] ?? name;
  const ox = catalog?.names.includes(leaf) && (!qualified || qualified[1] === catalog.server);
  const label = ox
    ? leaf
        .split("_")
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join("")
    : !qualified && Object.hasOwn(aliases, name)
      ? aliases[name]
      : leaf;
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
    icon: Object.hasOwn(icons, label) ? icons[label] : Wrench,
    summary: summary ? candidates[summary] : undefined,
  };
}
